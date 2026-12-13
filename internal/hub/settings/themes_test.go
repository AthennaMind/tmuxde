package settings

import (
	"encoding/json"
	"fmt"
	"maps"
	"slices"
	"strings"
	"testing"

	"tmuxde/internal/protocol"
)

// The shared fixtures run in TestDocumentContract. These cases cover JSON
// escapes, number forms and limits at their edges.

func TestValidateThemes(t *testing.T) {
	theme := func(extra string) string {
		return `{"themes":[{"id":"deepSea","name":"Deep Sea","scheme":"dark"` + extra + `}]}`
	}
	layer := func(fields string) string {
		return theme(`,"shadows":{"float":[{` + fields + `}]}`)
	}
	device := func(updatedAt string) string {
		return `{"devices":{"3f9a0c1d2e4b5a69":{"name":"Pixel","mode":"dark","darkTheme":"deepSea","lightTheme":"tmuxdeLight","updatedAt":"` + updatedAt + `"}}}`
	}
	tests := []struct {
		name string
		body string
		ok   bool
	}{
		{"empty object", `{}`, true},
		{"white space around", " \n{}\t\r\n", true},
		{"empty lists", `{"themes":[],"devices":{}}`, true},
		{"minimal theme", theme(``), true},
		{"escaped field name", `{"themes":[{"\u0069d":"deepSea","name":"Deep Sea","scheme":"dark"}]}`, true},
		{"duplicate field, last wins", `{"themes":[{"id":"Bad","id":"deepSea","name":"Deep Sea","scheme":"dark"}]}`, true},
		{"duplicate field, last loses", `{"themes":[{"id":"deepSea","id":"Bad","name":"Deep Sea","scheme":"dark"}]}`, false},
		{"escaped semicolon", theme(`,"colors":{"brand":"#fff\u003b"}`), false},
		{"escaped url(", theme(`,"colors":{"brand":"\u0055rl(x)"}`), false},
		{"escaped backslash", theme(`,"colors":{"brand":"\\66"}`), false},
		{"url without a paren", theme(`,"colors":{"brand":"url"}`), true},
		{"url and a space before the paren", theme(`,"colors":{"brand":"url (x)"}`), true},
		{"lone surrogate in a color", theme(`,"seeds":{"accent":"\ud800"}`), true},
		{"weight as 500.0", theme(`,"fonts":{"code":{"weight":500.0}}`), true},
		{"weight as 5e2", theme(`,"fonts":{"code":{"weight":5e2}}`), true},
		{"weight null", theme(`,"fonts":{"code":{"weight":null}}`), false},
		{"weight 100 and 900", theme(`,"fonts":{"terminal":{"weight":100,"boldWeight":900}}`), true},
		{"weight 150", theme(`,"fonts":{"sans":{"weight":150}}`), false},
		{"weight 1000", theme(`,"fonts":{"sans":{"weight":1000}}`), false},
		{"size at the edges", theme(`,"fonts":{"code":{"size":9},"terminal":{"size":28}}`), true},
		{"size 8.9", theme(`,"fonts":{"code":{"size":8.9}}`), false},
		{"size 13.5", theme(`,"fonts":{"code":{"size":13.5}}`), true},
		{"line height at the edges", theme(`,"fonts":{"code":{"lineHeight":1},"terminal":{"lineHeight":2}}`), true},
		{"line height 2.01", theme(`,"fonts":{"code":{"lineHeight":2.01}}`), false},
		{"letter spacing at the edges", theme(`,"fonts":{"chrome":{"letterSpacing":-0.05},"sans":{"letterSpacing":0.2}}`), true},
		{"letter spacing -0.051", theme(`,"fonts":{"chrome":{"letterSpacing":-0.051}}`), false},
		{"ligatures false", theme(`,"fonts":{"code":{"ligatures":false}}`), true},
		{"ligatures as 0", theme(`,"fonts":{"code":{"ligatures":0}}`), false},
		{"ligatures as a string", theme(`,"fonts":{"code":{"ligatures":"true"}}`), false},
		{"feature with a value", theme(`,"fonts":{"code":{"features":["ss01","cv02=3","zero","cv11=99","liga=0"]}}`), true},
		{"feature value 100", theme(`,"fonts":{"code":{"features":["cv02=100"]}}`), false},
		{"feature value with a leading zero", theme(`,"fonts":{"code":{"features":["cv02=03"]}}`), false},
		{"feature in upper case", theme(`,"fonts":{"code":{"features":["SS01"]}}`), false},
		{"feature of three characters", theme(`,"fonts":{"code":{"features":["ss1"]}}`), false},
		{"terminal ligatures", theme(`,"fonts":{"terminal":{"ligatures":true}}`), false},
		{"chrome size", theme(`,"fonts":{"chrome":{"size":12}}`), false},
		{"old flat font", theme(`,"fonts":{"code":"monospace"}`), false},
		{"old weight key", theme(`,"fonts":{"codeWeight":500}`), false},
		{"palette reference with alpha", theme(`,"palette":{"bg":"#000"},"colors":{"brand":"$bg/40"}`), true},
		{"palette key of 32 characters", theme(`,"palette":{"a` + strings.Repeat("b", 31) + `":"#000"}`), true},
		{"palette key of 33 characters", theme(`,"palette":{"a` + strings.Repeat("b", 32) + `":"#000"}`), false},
		{"palette key with a dot", theme(`,"palette":{"bg.alt":"#000"}`), false},
		{"pair", theme(`,"pair":"paper"`), true},
		{"pair with a dash", theme(`,"pair":"pa-per"`), false},
		{"radius at the edges", theme(`,"layout":{"radius":0}`), true},
		{"radius 2", theme(`,"layout":{"radius":2}`), true},
		{"radius 2.1", theme(`,"layout":{"radius":2.1}`), false},
		{"border width 2", theme(`,"layout":{"borderWidth":2}`), true},
		{"border width 1.5", theme(`,"layout":{"borderWidth":1.5}`), false},
		{"focus width 4", theme(`,"layout":{"focusWidth":4}`), true},
		{"focus width 2.5", theme(`,"layout":{"focusWidth":2.5}`), false},
		{"focus width 5", theme(`,"layout":{"focusWidth":5}`), false},
		{"corners", theme(`,"layout":{"corners":"round"}`), false},
		{"uiScale at 0.85", theme(`,"layout":{"uiScale":0.85}`), true},
		{"uiScale at 1.3", theme(`,"layout":{"uiScale":1.3}`), true},
		{"uiScale out of float range", theme(`,"layout":{"uiScale":1e400}`), false},
		{"uiScale as true", theme(`,"layout":{"uiScale":true}`), false},
		{"shadow offsets at the edges", layer(`"x":-64,"y":64,"blur":128,"spread":-0,"color":"#000"`), true},
		{"shadow x as 1.0", layer(`"x":1.0,"y":0,"blur":0,"spread":0,"color":"#000"`), true},
		{"shadow x as 1.5", layer(`"x":1.5,"y":0,"blur":0,"spread":0,"color":"#000"`), false},
		{"shadow color null", layer(`"x":0,"y":0,"blur":0,"spread":0,"color":null`), false},
		{"empty rule token", theme(`,"monaco":{"rules":[{"token":"","fontStyle":""}]}`), true},
		{"updatedAt with nine digits", device("2026-12-08T21:00:00.123456789Z"), true},
		{"updatedAt with ten digits", device("2026-12-08T21:00:00.1234567891Z"), false},
		{"updatedAt with an offset", device("2026-12-08T21:00:00+05:30"), true},
		{"updatedAt with a lower case z", device("2026-12-08T21:00:00z"), false},
		{"updatedAt with a space", device("2026-12-08 21:00:00Z"), false},
		{"updatedAt at hour 24", device("2026-12-08T24:00:00Z"), false},
		{"updatedAt with a trailing newline", device(`2026-12-08T21:00:00Z\n`), false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			checkValidate(t, NameThemes, []byte(tt.body), tt.ok)
		})
	}
}

func TestValidateThemesNames(t *testing.T) {
	name := func(s string) []byte {
		b, err := json.Marshal(map[string]any{"themes": []map[string]string{{"id": "a", "name": s, "scheme": "light"}}})
		if err != nil {
			t.Fatal(err)
		}
		return b
	}
	// 32 astral characters are 64 UTF-16 units and 128 bytes.
	checkValidate(t, NameThemes, name(strings.Repeat("\U0001F30A", 32)), true)
	checkValidate(t, NameThemes, name(strings.Repeat("\U0001F30A", 33)), false)
	checkValidate(t, NameThemes, name(strings.Repeat("n", 64)), true)
	checkValidate(t, NameThemes, name(strings.Repeat("n", 65)), false)
	// 43 characters, but 129 bytes.
	checkValidate(t, NameThemes, name(strings.Repeat("€", 43)), false)
}

func TestValidateThemesLimits(t *testing.T) {
	marshal := func(v any) []byte {
		b, err := json.Marshal(v)
		if err != nil {
			t.Fatal(err)
		}
		return b
	}
	themes := func(n int) []byte {
		list := make([]map[string]string, n)
		for i := range list {
			list[i] = map[string]string{"id": fmt.Sprintf("theme%d", i), "name": "T", "scheme": "dark"}
		}
		return marshal(map[string]any{"themes": list})
	}
	withTheme := func(field string, value any) []byte {
		return marshal(map[string]any{"themes": []map[string]any{{"id": "a", "name": "A", "scheme": "dark", field: value}}})
	}
	colors := func(n int, prefix string) map[string]string {
		m := map[string]string{}
		for i := range n {
			m[fmt.Sprintf("%s%d", prefix, i)] = "#fff"
		}
		return m
	}
	features := func(n int) []string {
		list := make([]string, n)
		for i := range list {
			list[i] = fmt.Sprintf("ss%02d", i%20+1)
		}
		return list
	}
	rules := func(n int) map[string]any {
		list := make([]map[string]string, n)
		for i := range list {
			list[i] = map[string]string{"token": "comment"}
		}
		return map[string]any{"rules": list}
	}
	layers := func(n int) map[string]any {
		list := make([]map[string]any, n)
		for i := range list {
			list[i] = map[string]any{"x": 0, "y": 0, "blur": 0, "spread": 0, "color": "#000"}
		}
		return map[string]any{"ambient": list}
	}
	devices := func(n int) []byte {
		m := map[string]any{}
		for i := range n {
			m[fmt.Sprintf("%016x", i)] = map[string]string{
				"name": "D", "mode": "system", "darkTheme": "a", "lightTheme": "b",
				"updatedAt": "2026-12-08T21:00:00Z",
			}
		}
		return marshal(map[string]any{"devices": m})
	}
	for _, tt := range []struct {
		name      string
		at, above []byte
	}{
		{"themes", themes(maxThemes), themes(maxThemes + 1)},
		{"colors", withTheme("colors", colors(maxThemeColors, "a.k")), withTheme("colors", colors(maxThemeColors+1, "a.k"))},
		{"monaco colors", withTheme("monaco", map[string]any{"colors": colors(maxMonacoColors, "editor.c")}),
			withTheme("monaco", map[string]any{"colors": colors(maxMonacoColors+1, "editor.c")})},
		{"monaco rules", withTheme("monaco", rules(maxMonacoRules)), withTheme("monaco", rules(maxMonacoRules+1))},
		{"shadow layers", withTheme("shadows", layers(maxShadowLayers)), withTheme("shadows", layers(maxShadowLayers+1))},
		{"devices", devices(maxDevices), devices(maxDevices + 1)},
		{"color bytes", withTheme("colors", map[string]string{"brand": "#" + strings.Repeat("a", maxThemeString-1)}),
			withTheme("colors", map[string]string{"brand": "#" + strings.Repeat("a", maxThemeString)})},
		{"font bytes", withTheme("fonts", map[string]any{"code": map[string]string{"family": strings.Repeat("a", maxThemeFont)}}),
			withTheme("fonts", map[string]any{"code": map[string]string{"family": strings.Repeat("a", maxThemeFont+1)}})},
		{"palette", withTheme("palette", colors(maxPalette, "c")), withTheme("palette", colors(maxPalette+1, "c"))},
		{"font features", withTheme("fonts", map[string]any{"sans": map[string]any{"features": features(maxFontFeatures)}}),
			withTheme("fonts", map[string]any{"sans": map[string]any{"features": features(maxFontFeatures + 1)}})},
		{"color key length", withTheme("colors", map[string]string{strings.Repeat("a", maxColorKey): "#fff"}),
			withTheme("colors", map[string]string{strings.Repeat("a", maxColorKey+1): "#fff"})},
		{"monaco color key length", withTheme("monaco", map[string]any{"colors": map[string]string{strings.Repeat("a", maxColorKey): "#fff"}}),
			withTheme("monaco", map[string]any{"colors": map[string]string{strings.Repeat("a", maxColorKey+1): "#fff"}})},
	} {
		t.Run(tt.name, func(t *testing.T) {
			checkValidate(t, NameThemes, tt.at, true)
			checkValidate(t, NameThemes, tt.above, false)
		})
	}
}

// TestDocumentNames keeps the stored documents and the names the protocol
// accepts in step.
func TestDocumentNames(t *testing.T) {
	got := slices.Sorted(maps.Keys(documents))
	want := slices.Sorted(slices.Values(protocol.HubDocumentNames))
	if !slices.Equal(got, want) {
		t.Fatalf("documents %v, protocol.HubDocumentNames %v", got, want)
	}
}
