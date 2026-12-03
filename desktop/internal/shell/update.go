package shell

// Updates come from the newest GitHub release. Wails downloads the app
// archive and checks its sha256 from the release checksum file. Before the
// app restarts into it, codesign must confirm the unpacked app carries this
// project's signature, so a changed release asset cannot install.

import (
	"bytes"
	"context"
	"crypto/sha1"
	"crypto/x509"
	"encoding/pem"
	"encoding/xml"
	"errors"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"github.com/wailsapp/wails/v3/pkg/updater"
	"github.com/wailsapp/wails/v3/pkg/updater/providers/github"
)

const (
	// UpdateRepository publishes the desktop releases.
	UpdateRepository = "AthennaMind/tmuxde"
	// UpdateChecksums names the release file with sha256 sums of the
	// desktop assets. Every release uses this name.
	UpdateChecksums = "TmuxDE_macos_checksums.txt"

	appArchivePrefix = "TmuxDE_"
	appArchiveSuffix = "_macos_universal.app.tar.gz"
)

// AppArchive is the release asset name of the app archive for version.
func AppArchive(version string) string {
	return appArchivePrefix + version + appArchiveSuffix
}

// MatchAppArchive picks the app archive among release assets. Releases also
// carry server archives for macOS, so the default matcher would pick one.
func MatchAppArchive(_ updater.CheckRequest, assets []github.ReleaseAsset) int {
	for i, a := range assets {
		if strings.HasPrefix(a.Name, appArchivePrefix) && strings.HasSuffix(a.Name, appArchiveSuffix) {
			return i
		}
	}
	return -1
}

// Feed finds updates in the GitHub releases. It refuses a release without a
// checksum, since Wails would install an unchecked download.
type Feed struct {
	updater.Provider
}

// NewFeed reads releases through client. An empty api uses api.github.com.
func NewFeed(client *http.Client, api string) (*Feed, error) {
	p, err := github.New(github.Config{
		Repository:    UpdateRepository,
		BaseURL:       api,
		AssetMatcher:  MatchAppArchive,
		ChecksumAsset: UpdateChecksums,
		HTTPClient:    client,
	})
	if err != nil {
		return nil, err
	}
	return &Feed{Provider: p}, nil
}

// Check returns the newest release when it is newer than req, or nil.
func (f *Feed) Check(ctx context.Context, req updater.CheckRequest) (*updater.Release, error) {
	rel, err := f.Provider.Check(ctx, req)
	if err != nil || rel == nil {
		return rel, err
	}
	if rel.Verification == nil || len(rel.Verification.Digest) == 0 {
		return nil, fmt.Errorf("release %s has no checksum for %s", rel.Version, rel.Artifact.Filename)
	}
	return rel, nil
}

// SignerRequirement is the codesign requirement an update must meet: bundle
// ID id, signed with the certificate in certPEM.
func SignerRequirement(id string, certPEM []byte) (string, error) {
	block, _ := pem.Decode(certPEM)
	if block == nil || block.Type != "CERTIFICATE" {
		return "", errors.New("signing certificate is not a PEM certificate")
	}
	if _, err := x509.ParseCertificate(block.Bytes); err != nil {
		return "", fmt.Errorf("signing certificate: %w", err)
	}
	// codesign names certificates by the SHA-1 of their DER bytes.
	sum := sha1.Sum(block.Bytes)
	return fmt.Sprintf(`identifier "%s" and certificate leaf = H"%x"`, id, sum), nil
}

// BundlePath is the .app bundle around executable. Updates replace the
// whole bundle, so a bare binary cannot update.
func BundlePath(executable string) (string, error) {
	macOS := filepath.Dir(executable)
	contents := filepath.Dir(macOS)
	app := filepath.Dir(contents)
	if filepath.Base(macOS) != "MacOS" || filepath.Base(contents) != "Contents" || filepath.Ext(app) != ".app" {
		return "", errors.New("updates need the app bundle, and this copy runs outside one")
	}
	// macOS runs a quarantined app from a random read only copy.
	if strings.Contains(app, "/AppTranslocation/") {
		return "", errors.New("macOS runs this copy from a temporary location. Move TmuxDE to the Applications folder, open it from there and try again")
	}
	return app, nil
}

// CheckWritable fails when the app cannot write next to its bundle, where
// the update unpacks and swaps.
func CheckWritable(dir string) error {
	f, err := os.CreateTemp(dir, ".tmuxde-update-check-*")
	if err != nil {
		return fmt.Errorf("cannot write to %s, so the update cannot install. Install it from the disk image instead", dir)
	}
	name := f.Name()
	_ = f.Close()
	return os.Remove(name)
}

// Runner runs a command and returns its combined output. Tests replace it.
type Runner func(ctx context.Context, name string, args ...string) ([]byte, error)

// RunCommand is the real Runner.
func RunCommand(ctx context.Context, name string, args ...string) ([]byte, error) {
	return exec.CommandContext(ctx, name, args...).CombinedOutput()
}

// VerifyBundle checks an unpacked update before it replaces the app. It
// must meet requirement, carry bundle ID id and the version numbers of
// version. Bundle versions hold numbers only, so 1.2.3-rc.1 means 1.2.3.
func VerifyBundle(ctx context.Context, run Runner, app, requirement, id, version string) error {
	if filepath.Ext(app) != ".app" {
		return fmt.Errorf("update %s is not an app bundle", filepath.Base(app))
	}
	// codesign is part of every macOS install, outside Xcode and the
	// command line tools. A failure to start it still blocks the update.
	out, err := run(ctx, "/usr/bin/codesign", "--verify", "--deep", "--strict", "-R", "="+requirement, app)
	var exit *exec.ExitError
	if err != nil && !errors.As(err, &exit) {
		return fmt.Errorf("could not run codesign to check the update: %w", err)
	}
	if err != nil {
		return fmt.Errorf("update is not signed by the TmuxDE project: %s", firstLine(out, err))
	}
	data, err := os.ReadFile(filepath.Join(app, "Contents", "Info.plist"))
	if err != nil {
		return fmt.Errorf("read update Info.plist: %w", err)
	}
	if got, _ := PlistString(data, "CFBundleIdentifier"); got != id {
		return fmt.Errorf("update has bundle ID %q, want %q", got, id)
	}
	want, _, _ := strings.Cut(version, "-")
	if got, _ := PlistString(data, "CFBundleShortVersionString"); got != want {
		return fmt.Errorf("update has version %q, want %q", got, want)
	}
	return nil
}

func firstLine(out []byte, err error) string {
	line, _, _ := strings.Cut(strings.TrimSpace(string(out)), "\n")
	if line == "" {
		return err.Error()
	}
	return line
}

// plist is the top level dict of an XML property list. Nested values stay
// whole, so only top level keys match.
type plist struct {
	XMLName xml.Name `xml:"plist"`
	Dict    struct {
		Items []struct {
			XMLName xml.Name
			Text    string `xml:",chardata"`
		} `xml:",any"`
	} `xml:"dict"`
}

// PlistString is the string value of top level key in an XML property
// list.
func PlistString(data []byte, key string) (string, bool) {
	var p plist
	dec := xml.NewDecoder(bytes.NewReader(data))
	if err := dec.Decode(&p); err != nil {
		return "", false
	}
	items := p.Dict.Items
	for i := 0; i+1 < len(items); i++ {
		if items[i].XMLName.Local == "key" && strings.TrimSpace(items[i].Text) == key {
			if items[i+1].XMLName.Local != "string" {
				return "", false
			}
			return strings.TrimSpace(items[i+1].Text), true
		}
	}
	return "", false
}
