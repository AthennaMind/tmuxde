package shell

import (
	"encoding/json"
	"errors"
	"net/url"
	"path"
	"strings"
	"unicode"
	"unicode/utf8"
)

// Prefix marks bridge messages. Wails keeps messages that start with
// "wails:" for itself.
const Prefix = "tmuxde:"

// Message types.
const (
	// TypeHello asks the start page state. Start page only.
	TypeHello = "hello"
	// TypeConnect checks and opens a server. Start page only.
	TypeConnect = "connect"
	// TypeOpen opens a web link in the system browser.
	TypeOpen = "open"
	// TypeDownload saves a server file URL to disk. Server page only.
	TypeDownload = "download"
	// TypeSave saves text from the page to disk. Server page only.
	TypeSave = "save"
	// TypeTitleBar switches the native title bar on or off. Server page
	// only.
	TypeTitleBar = "titlebar"
	// TypeChangeServer returns to the start page. Server page only.
	TypeChangeServer = "change-server"
	// TypeState asks for app settings the UI shows. Server page only.
	TypeState = "state"
	// TypeAutoUpdate turns daily update checks on or off. Server page
	// only.
	TypeAutoUpdate = "auto-update"
	// TypeCheckUpdate checks for an update now. Server page only.
	TypeCheckUpdate = "check-update"
)

// Largest text a save message may carry. Bigger exports go through
// download.
const MaxSaveBytes = 16 << 20

// Message is one bridge request from a page.
type Message struct {
	Type   string `json:"type"`
	Server string `json:"server,omitempty"`
	URL    string `json:"url,omitempty"`
	Name   string `json:"name,omitempty"`
	Text   string `json:"text,omitempty"`
	Native bool   `json:"native,omitempty"`
	// Enabled is the switch value of an auto-update message.
	Enabled bool `json:"enabled,omitempty"`
}

// Sender says which page sent a message.
type Sender int

const (
	// Unknown pages get nothing.
	Unknown Sender = iota
	// StartPage is the bundled start page.
	StartPage
	// ServerPage is the main frame of the configured server.
	ServerPage
)

// SenderOf classifies a message by its frame URL. Child frames never
// count, so an iframe cannot reach the bridge.
func SenderOf(frameURL string, mainFrame bool, server string) Sender {
	switch {
	case !mainFrame:
		return Unknown
	case IsStartPage(frameURL):
		return StartPage
	case SameOrigin(frameURL, server):
		return ServerPage
	}
	return Unknown
}

// ParseMessage decodes raw and checks that from may send it. ok is false
// for messages that are not for the bridge at all.
func ParseMessage(raw string, from Sender, server string) (m Message, ok bool, err error) {
	body, found := strings.CutPrefix(raw, Prefix)
	if !found {
		return m, false, nil
	}
	if len(body) > MaxSaveBytes+4096 {
		return m, true, errors.New("message too large")
	}
	if err := json.Unmarshal([]byte(body), &m); err != nil {
		return m, true, errors.New("message is not valid JSON")
	}
	switch m.Type {
	case TypeHello, TypeConnect:
		if from != StartPage {
			return m, true, errors.New(m.Type + " is for the start page")
		}
	case TypeOpen:
		if from == Unknown {
			return m, true, errors.New("open from unknown page")
		}
		if !ExternalURL(m.URL) {
			return m, true, errors.New("only http and https links open outside")
		}
	case TypeDownload:
		if from != ServerPage {
			return m, true, errors.New("download is for the server page")
		}
		if err := fileURL(m.URL, server); err != nil {
			return m, true, err
		}
		m.Name = SafeFileName(m.Name)
	case TypeTitleBar, TypeChangeServer, TypeState, TypeAutoUpdate, TypeCheckUpdate:
		if from != ServerPage {
			return m, true, errors.New(m.Type + " is for the server page")
		}
	case TypeSave:
		if from != ServerPage {
			return m, true, errors.New("save is for the server page")
		}
		if len(m.Text) > MaxSaveBytes {
			return m, true, errors.New("text too large")
		}
		m.Name = SafeFileName(m.Name)
	default:
		return m, true, errors.New("unknown message type")
	}
	return m, true, nil
}

// fileURL accepts only the server's /file endpoint, so a page cannot make
// the app fetch other addresses.
func fileURL(raw, server string) error {
	u, err := url.Parse(raw)
	if err != nil || !SameOrigin(raw, server) || u.User != nil {
		return errors.New("download must come from the server")
	}
	if u.Path != "/file" {
		return errors.New("download must use the file endpoint")
	}
	return nil
}

// Longest file name kept, in bytes. APFS allows 255.
const maxNameBytes = 200

// SafeFileName keeps the last path element of name and drops control
// characters and leading dots. An empty result becomes "download".
func SafeFileName(name string) string {
	name = strings.ReplaceAll(name, "\\", "/")
	name = path.Base(name)
	name = strings.Map(func(r rune) rune {
		if r == utf8.RuneError || unicode.IsControl(r) || r == ':' {
			return -1
		}
		return r
	}, name)
	name = strings.TrimLeft(strings.TrimSpace(name), ".")
	for len(name) > maxNameBytes {
		_, size := utf8.DecodeLastRuneInString(name)
		name = name[:len(name)-size]
	}
	if name == "" || name == "/" {
		return "download"
	}
	return name
}
