package shell

import (
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/url"
	"path"
	"regexp"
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
	// TypeDownload was the plain file download. Server files now arrive
	// sealed, so it is refused, and sealed bytes never land on disk as
	// they are. Older servers still send it.
	TypeDownload = "download"
	// TypeDownloadSealed saves a sealed server file to disk. The app opens
	// it with the key from the page. Server page only.
	TypeDownloadSealed = "download-sealed"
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
	// TypeAppearance reports the theme on screen, so the window follows
	// it. Server page only. Older apps drop it.
	TypeAppearance = "appearance"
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
	// Key, FileID and Size name the file of a download-sealed message:
	// standard base64 of the 32 byte file key, 32 lower case hex
	// characters and the plaintext size in bytes.
	Key    string `json:"key,omitempty"`
	FileID string `json:"fileId,omitempty"`
	Size   int64  `json:"size,omitempty"`
	// Sealed holds the checked key, ID and size of a download-sealed
	// message. ParseMessage sets it. A page cannot.
	Sealed *SealedFile `json:"-"`
	// Mode, Scheme and Background describe the theme of an appearance
	// message, see Appearance.
	Mode       string `json:"mode,omitempty"`
	Scheme     string `json:"scheme,omitempty"`
	Background string `json:"background,omitempty"`
	// Appearance holds the checked fields of an appearance message.
	// ParseMessage sets it. A page cannot.
	Appearance *Appearance `json:"-"`
}

// ErrPlainDownload refuses the plain download message.
var ErrPlainDownload = errors.New("this server sends files the old way, which this app no longer saves. Update the server to download files")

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
		return m, true, ErrPlainDownload
	case TypeDownloadSealed:
		if from != ServerPage {
			return m, true, errors.New("download-sealed is for the server page")
		}
		file, err := sealedDownload(m, server)
		if err != nil {
			return m, true, err
		}
		m.Sealed = &file
		m.Name = SafeFileName(m.Name)
	case TypeTitleBar, TypeChangeServer, TypeState, TypeAutoUpdate, TypeCheckUpdate:
		if from != ServerPage {
			return m, true, errors.New(m.Type + " is for the server page")
		}
	case TypeAppearance:
		if from != ServerPage {
			return m, true, errors.New("appearance is for the server page")
		}
		a, err := NewAppearance(m.Mode, m.Scheme, m.Background)
		if err != nil {
			return m, true, err
		}
		m.Appearance = &a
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

var (
	// fileIDPattern is 16 bytes as lower case hex.
	fileIDPattern = regexp.MustCompile(`^[0-9a-f]{32}$`)
	// machinePattern covers "local" and hub machine IDs.
	machinePattern = regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`)
	// ticketPattern covers URL safe and standard base64, hex and dots.
	ticketPattern = regexp.MustCompile(`^[A-Za-z0-9._~+/=-]{1,512}$`)
)

// sealedDownload checks a download-sealed message and decodes its file.
func sealedDownload(m Message, server string) (SealedFile, error) {
	if !fileIDPattern.MatchString(m.FileID) {
		return SealedFile{}, errors.New("file ID must be 32 lower case hex characters")
	}
	id, err := hex.DecodeString(m.FileID)
	if err != nil {
		return SealedFile{}, errors.New("file ID is not hex")
	}
	// The decoder skips line breaks, so the key must also encode back to
	// the same text.
	key, err := base64.StdEncoding.Strict().DecodeString(m.Key)
	if err != nil || len(key) != FileKeySize || base64.StdEncoding.EncodeToString(key) != m.Key {
		return SealedFile{}, errors.New("file key must be standard base64 of 32 bytes")
	}
	if m.Size < 0 || m.Size > MaxSealedFileSize {
		return SealedFile{}, errors.New("file size is out of range")
	}
	if err := sealedFileURL(m.URL, server, m.FileID); err != nil {
		return SealedFile{}, err
	}
	return SealedFile{Key: key, ID: id, Size: m.Size}, nil
}

// sealedFileURL accepts only GET /file?machine=<id>&id=<fileId>&ticket=<t>
// on the server, so a page cannot make the app fetch other addresses. The
// URL carries no path, token or other field.
func sealedFileURL(raw, server, fileID string) error {
	u, err := url.Parse(raw)
	if err != nil || !SameOrigin(raw, server) || u.User != nil || u.Opaque != "" {
		return errors.New("download must come from the server")
	}
	if u.EscapedPath() != "/file" || u.Fragment != "" || u.RawFragment != "" {
		return errors.New("download must use the file endpoint")
	}
	query, err := url.ParseQuery(u.RawQuery)
	if err != nil || len(query) != 3 {
		return errors.New("download URL must hold machine, id and ticket only")
	}
	for key, pattern := range map[string]*regexp.Regexp{
		"machine": machinePattern,
		"id":      fileIDPattern,
		"ticket":  ticketPattern,
	} {
		if values := query[key]; len(values) != 1 || !pattern.MatchString(values[0]) {
			return errors.New("download URL must hold machine, id and ticket only")
		}
	}
	if query.Get("id") != fileID {
		return errors.New("download URL names another file")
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
