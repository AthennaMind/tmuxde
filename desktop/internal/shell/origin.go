// Package shell holds the desktop app logic that needs no native window:
// server addresses, saved settings, bridge messages and downloads. The
// main package wires it to the webview.
package shell

import (
	"errors"
	"net"
	"net/url"
	"strings"
)

// NormalizeServer turns what the user typed into a server origin such as
// https://host:8443. A bare host gets https. Plain http is allowed only for
// loopback hosts, because other plain origins are not a secure context and
// the UI loses clipboard, microphone and WebCrypto there.
func NormalizeServer(raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "", errors.New("enter the server address")
	}
	if !strings.Contains(raw, "://") {
		raw = "https://" + raw
	}
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" || u.Hostname() == "" {
		return "", errors.New("server address is not valid")
	}
	if u.User != nil {
		return "", errors.New("server address must not hold a user name or password")
	}
	if u.RawQuery != "" || u.Fragment != "" || (u.Path != "" && u.Path != "/") {
		return "", errors.New("use the server address without a path")
	}
	origin, ok := originOf(u)
	if !ok {
		return "", errors.New("server address must use https")
	}
	if strings.HasPrefix(origin, "http://") && !loopback(u.Hostname()) {
		return "", errors.New("plain http works only for localhost, use https")
	}
	return origin, nil
}

// SameOrigin reports whether raw points at origin. Default ports and host
// case do not matter.
func SameOrigin(raw, origin string) bool {
	if origin == "" {
		return false
	}
	u, err := url.Parse(raw)
	if err != nil {
		return false
	}
	got, ok := originOf(u)
	return ok && got == origin
}

// IsStartPage reports whether raw is the bundled start page. Wails serves it
// from wails://localhost on macOS and Linux and http://wails.localhost on
// Windows.
func IsStartPage(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil {
		return false
	}
	host := strings.ToLower(u.Host)
	switch strings.ToLower(u.Scheme) {
	case "wails":
		return host == "localhost"
	case "http", "https":
		return host == "wails.localhost"
	}
	return false
}

// ExternalURL reports whether raw may open in the system browser.
func ExternalURL(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" {
		return false
	}
	scheme := strings.ToLower(u.Scheme)
	return scheme == "https" || scheme == "http"
}

// originOf returns scheme://host[:port] in lower case, without a default
// port. Only http and https have an origin here.
func originOf(u *url.URL) (string, bool) {
	scheme := strings.ToLower(u.Scheme)
	if scheme != "https" && scheme != "http" {
		return "", false
	}
	host := strings.ToLower(u.Hostname())
	if host == "" {
		return "", false
	}
	port := u.Port()
	if (scheme == "https" && port == "443") || (scheme == "http" && port == "80") {
		port = ""
	}
	if strings.Contains(host, ":") {
		host = "[" + host + "]"
	}
	if port != "" {
		host += ":" + port
	}
	return scheme + "://" + host, true
}

func loopback(host string) bool {
	if strings.EqualFold(host, "localhost") {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}
