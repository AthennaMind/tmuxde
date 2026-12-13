package settings

import (
	"encoding/json"
	"fmt"
	"maps"
	"math"
	"regexp"
	"slices"
	"strings"

	"tmuxde/internal/protocol"
)

// Limits of the themes document, shared with ui/src/protocol/themes.ts.
const (
	maxThemes         = 64
	maxThemeColors    = 200
	maxMonacoColors   = 300
	maxColorKey       = 128
	maxMonacoRules    = 200
	maxShadowLayers   = 4
	maxDevices        = 32
	maxPalette        = 32
	maxFontFeatures   = 16
	maxThemeName      = 64  // UTF-16 code units, as JavaScript counts
	maxThemeString    = 128 // UTF-8 bytes
	maxThemeFont      = 256 // UTF-8 bytes
	maxUpdatedAt      = 40
	minUIScale        = 0.85
	maxUIScale        = 1.3
	minFontSize       = 9
	maxFontSize       = 28
	minLineHeight     = 1
	maxLineHeight     = 2
	minLetterSpacing  = -0.05
	maxLetterSpacing  = 0.2
	minRadius         = 0
	maxRadius         = 2
	minFocusWidth     = 1
	maxFocusWidth     = 4
	maxShadowOffset   = 64
	maxShadowBlur     = 128
	unsafeTextMessage = `may not contain ; { } < > \ or url(`
)

// Patterns shared with ui/src/protocol/themes.ts. Go and JavaScript agree
// on ^ and $ without the m flag: both match only at the ends of the input.
var (
	themeIDPattern        = regexp.MustCompile(`^[a-z][a-zA-Z0-9]{0,47}$`)
	themeTokenKeyPattern  = regexp.MustCompile(`^[a-z][a-zA-Z0-9]*(\.[a-z][a-zA-Z0-9]*)*$`)
	monacoColorKeyPattern = regexp.MustCompile(`^[a-zA-Z][a-zA-Z0-9]*([.-][a-zA-Z0-9]+)*$`)
	monacoTokenPattern    = regexp.MustCompile(`^[a-zA-Z0-9.-]{0,64}$`)
	fontStylePattern      = regexp.MustCompile(`^((italic|bold|underline|strikethrough)( (italic|bold|underline|strikethrough))*)?$`)
	paletteKeyPattern     = regexp.MustCompile(`^[a-z][a-zA-Z0-9]{0,31}$`)
	fontFeaturePattern    = regexp.MustCompile(`^[a-z0-9]{4}(=(0|[1-9][0-9]?))?$`)
	deviceKeyPattern      = regexp.MustCompile(`^[a-f0-9]{16}$`)
	terminalThemePattern  = regexp.MustCompile(`^[a-zA-Z0-9]{1,64}$`)
	updatedAtPattern      = regexp.MustCompile(`^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])T([01][0-9]|2[0-3]):[0-5][0-9]:([0-5][0-9]|60)(\.[0-9]{1,9})?(Z|[+-]([01][0-9]|2[0-3]):[0-5][0-9])$`)
)

// unsafeThemeText matches text no string value may hold: ;, {, }, <, >, a
// backslash, or url( in any case. The browser never writes a user string
// into CSS, so this is defense in depth.
var unsafeThemeText = regexp.MustCompile(`[;{}<>\\]|[uU][rR][lL]\(`)

// Fields of each object in the themes document. Every object is strict.
var (
	themesFields = []string{"themes", "devices"}
	themeFields  = []string{
		"id", "name", "scheme", "extends", "pair", "palette", "seeds", "colors",
		"terminal", "monaco", "fonts", "layout", "shadows",
	}
	seedFields     = []string{"background", "foreground", "accent"}
	monacoFields   = []string{"colors", "rules"}
	ruleFields     = []string{"token", "foreground", "background", "fontStyle"}
	fontFields     = []string{"chrome", "sans", "code", "terminal"}
	layoutFields   = []string{"density", "uiScale", "radius", "borderWidth", "focusWidth"}
	shadowFields   = []string{"ambient", "float"}
	layerFields    = []string{"x", "y", "blur", "spread", "color"}
	deviceFields   = []string{"name", "mode", "darkTheme", "lightTheme", "terminalTheme", "updatedAt"}
	terminalFields = []string{
		"foreground", "background", "cursor", "cursorAccent",
		"selectionBackground", "selectionForeground",
		"black", "red", "green", "yellow", "blue", "magenta", "cyan", "white",
		"brightBlack", "brightRed", "brightGreen", "brightYellow",
		"brightBlue", "brightMagenta", "brightCyan", "brightWhite",
	}
	// Fields of each font surface.
	surfaceFields = map[string][]string{
		"chrome":   {"family", "weight", "letterSpacing", "ligatures", "features"},
		"sans":     {"family", "weight", "letterSpacing", "ligatures", "features"},
		"code":     {"family", "weight", "size", "lineHeight", "letterSpacing", "ligatures", "features"},
		"terminal": {"family", "weight", "boldWeight", "size", "lineHeight", "letterSpacing"},
	}
)

// validateThemes wants an object with optional themes and devices, as the
// themes.json table in the theme engine plan describes. Strict color and
// font grammar is checked in the browser when a theme applies.
func validateThemes(body []byte) error {
	doc, err := object("", body)
	if err != nil {
		return err
	}
	if err := onlyFields("", doc, themesFields); err != nil {
		return err
	}
	if raw, ok := doc["themes"]; ok {
		if err := validateThemeList(raw); err != nil {
			return err
		}
	}
	if raw, ok := doc["devices"]; ok {
		if err := validateDevices(raw); err != nil {
			return err
		}
	}
	return nil
}

func validateThemeList(raw json.RawMessage) error {
	items, err := array("themes", raw)
	if err != nil {
		return err
	}
	if len(items) > maxThemes {
		return invalid("themes", fmt.Sprintf("must have at most %d themes", maxThemes))
	}
	ids := map[string]bool{}
	for i, item := range items {
		path := fmt.Sprintf("themes[%d]", i)
		id, err := validateTheme(path, item)
		if err != nil {
			return err
		}
		if ids[id] {
			return invalid(path+".id", "is a duplicate")
		}
		ids[id] = true
	}
	return nil
}

// validateTheme checks one theme and returns its id.
func validateTheme(path string, raw json.RawMessage) (string, error) {
	theme, err := object(path, raw)
	if err != nil {
		return "", err
	}
	if err := onlyFields(path, theme, themeFields); err != nil {
		return "", err
	}
	id, err := patternText(path+".id", theme["id"], themeIDPattern)
	if err != nil {
		return "", err
	}
	if err := nameText(path+".name", theme["name"]); err != nil {
		return "", err
	}
	if err := enumText(path+".scheme", theme["scheme"], "dark", "light"); err != nil {
		return "", err
	}
	checks := []struct {
		field string
		check func(path string, raw json.RawMessage) error
	}{
		{"extends", func(p string, r json.RawMessage) error {
			_, err := patternText(p, r, themeIDPattern)
			return err
		}},
		{"pair", func(p string, r json.RawMessage) error {
			_, err := patternText(p, r, themeIDPattern)
			return err
		}},
		{"palette", func(p string, r json.RawMessage) error {
			return colorMap(p, r, paletteKeyPattern, maxPalette)
		}},
		{"seeds", func(p string, r json.RawMessage) error { return colorObject(p, r, seedFields) }},
		{"colors", func(p string, r json.RawMessage) error {
			return colorMap(p, r, themeTokenKeyPattern, maxThemeColors)
		}},
		{"terminal", func(p string, r json.RawMessage) error { return colorObject(p, r, terminalFields) }},
		{"monaco", validateMonaco},
		{"fonts", validateFonts},
		{"layout", validateLayout},
		{"shadows", validateShadows},
	}
	for _, c := range checks {
		if raw, ok := theme[c.field]; ok {
			if err := c.check(path+"."+c.field, raw); err != nil {
				return "", err
			}
		}
	}
	return id, nil
}

func validateMonaco(path string, raw json.RawMessage) error {
	monaco, err := object(path, raw)
	if err != nil {
		return err
	}
	if err := onlyFields(path, monaco, monacoFields); err != nil {
		return err
	}
	if raw, ok := monaco["colors"]; ok {
		if err := colorMap(path+".colors", raw, monacoColorKeyPattern, maxMonacoColors); err != nil {
			return err
		}
	}
	raw, ok := monaco["rules"]
	if !ok {
		return nil
	}
	rules, err := array(path+".rules", raw)
	if err != nil {
		return err
	}
	if len(rules) > maxMonacoRules {
		return invalid(path+".rules", fmt.Sprintf("must have at most %d rules", maxMonacoRules))
	}
	for i, item := range rules {
		rulePath := fmt.Sprintf("%s.rules[%d]", path, i)
		rule, err := object(rulePath, item)
		if err != nil {
			return err
		}
		if err := onlyFields(rulePath, rule, ruleFields); err != nil {
			return err
		}
		if _, err := patternText(rulePath+".token", rule["token"], monacoTokenPattern); err != nil {
			return err
		}
		for _, field := range []string{"foreground", "background"} {
			if raw, ok := rule[field]; ok {
				if _, err := themeText(rulePath+"."+field, raw, maxThemeString); err != nil {
					return err
				}
			}
		}
		if raw, ok := rule["fontStyle"]; ok {
			if _, err := patternText(rulePath+".fontStyle", raw, fontStylePattern); err != nil {
				return err
			}
		}
	}
	return nil
}

func validateFonts(path string, raw json.RawMessage) error {
	fonts, err := object(path, raw)
	if err != nil {
		return err
	}
	if err := onlyFields(path, fonts, fontFields); err != nil {
		return err
	}
	for _, surface := range fontFields {
		if raw, ok := fonts[surface]; ok {
			if err := validateFontSurface(path+"."+surface, raw, surfaceFields[surface]); err != nil {
				return err
			}
		}
	}
	return nil
}

// validateFontSurface checks the font of one surface. fields lists what the
// surface takes; each is optional.
func validateFontSurface(path string, raw json.RawMessage, fields []string) error {
	font, err := object(path, raw)
	if err != nil {
		return err
	}
	if err := onlyFields(path, font, fields); err != nil {
		return err
	}
	for _, field := range slices.Sorted(maps.Keys(font)) {
		p, raw := path+"."+field, font[field]
		var err error
		switch field {
		case "family":
			_, err = themeText(p, raw, maxThemeFont)
		case "weight", "boldWeight":
			err = fontWeight(p, raw)
		case "size":
			err = numberBetween(p, raw, minFontSize, maxFontSize)
		case "lineHeight":
			err = numberBetween(p, raw, minLineHeight, maxLineHeight)
		case "letterSpacing":
			err = numberBetween(p, raw, minLetterSpacing, maxLetterSpacing)
		case "ligatures":
			err = boolean(p, raw)
		case "features":
			err = fontFeatures(p, raw)
		}
		if err != nil {
			return err
		}
	}
	return nil
}

// fontWeight wants 100 to 900 in steps of 100.
func fontWeight(path string, raw json.RawMessage) error {
	weight, err := number(path, raw)
	if err != nil {
		return err
	}
	if weight != math.Trunc(weight) || weight < 100 || weight > 900 || math.Mod(weight, 100) != 0 {
		return invalid(path, "must be 100 to 900 in steps of 100")
	}
	return nil
}

// fontFeatures wants at most maxFontFeatures OpenType tags such as ss01 or
// cv02=3.
func fontFeatures(path string, raw json.RawMessage) error {
	items, err := array(path, raw)
	if err != nil {
		return err
	}
	if len(items) > maxFontFeatures {
		return invalid(path, fmt.Sprintf("must have at most %d features", maxFontFeatures))
	}
	for i, item := range items {
		if _, err := patternText(fmt.Sprintf("%s[%d]", path, i), item, fontFeaturePattern); err != nil {
			return err
		}
	}
	return nil
}

func validateLayout(path string, raw json.RawMessage) error {
	layout, err := object(path, raw)
	if err != nil {
		return err
	}
	if err := onlyFields(path, layout, layoutFields); err != nil {
		return err
	}
	if raw, ok := layout["density"]; ok {
		if err := enumText(path+".density", raw, "compact", "default", "comfortable"); err != nil {
			return err
		}
	}
	if raw, ok := layout["uiScale"]; ok {
		if err := numberBetween(path+".uiScale", raw, minUIScale, maxUIScale); err != nil {
			return err
		}
	}
	if raw, ok := layout["radius"]; ok {
		if err := numberBetween(path+".radius", raw, minRadius, maxRadius); err != nil {
			return err
		}
	}
	if raw, ok := layout["borderWidth"]; ok {
		width, err := number(path+".borderWidth", raw)
		if err != nil {
			return err
		}
		if width != 1 && width != 2 {
			return invalid(path+".borderWidth", "must be 1 or 2")
		}
	}
	if raw, ok := layout["focusWidth"]; ok {
		if err := integerBetween(path+".focusWidth", raw, minFocusWidth, maxFocusWidth); err != nil {
			return err
		}
	}
	return nil
}

func validateShadows(path string, raw json.RawMessage) error {
	shadows, err := object(path, raw)
	if err != nil {
		return err
	}
	if err := onlyFields(path, shadows, shadowFields); err != nil {
		return err
	}
	for _, field := range shadowFields {
		raw, ok := shadows[field]
		if !ok {
			continue
		}
		layers, err := array(path+"."+field, raw)
		if err != nil {
			return err
		}
		if len(layers) > maxShadowLayers {
			return invalid(path+"."+field, fmt.Sprintf("must have at most %d layers", maxShadowLayers))
		}
		for i, item := range layers {
			if err := validateShadowLayer(fmt.Sprintf("%s.%s[%d]", path, field, i), item); err != nil {
				return err
			}
		}
	}
	return nil
}

func validateShadowLayer(path string, raw json.RawMessage) error {
	layer, err := object(path, raw)
	if err != nil {
		return err
	}
	if err := onlyFields(path, layer, layerFields); err != nil {
		return err
	}
	for _, field := range []string{"x", "y", "spread"} {
		if err := integerBetween(path+"."+field, layer[field], -maxShadowOffset, maxShadowOffset); err != nil {
			return err
		}
	}
	if err := integerBetween(path+".blur", layer["blur"], 0, maxShadowBlur); err != nil {
		return err
	}
	_, err = themeText(path+".color", layer["color"], maxThemeString)
	return err
}

func validateDevices(raw json.RawMessage) error {
	devices, err := object("devices", raw)
	if err != nil {
		return err
	}
	if len(devices) > maxDevices {
		return invalid("devices", fmt.Sprintf("must have at most %d devices", maxDevices))
	}
	for _, key := range slices.Sorted(maps.Keys(devices)) {
		path := fmt.Sprintf("devices[%q]", key)
		if !deviceKeyPattern.MatchString(key) {
			return invalid(path, "is not a device key")
		}
		if err := validateDevice(path, devices[key]); err != nil {
			return err
		}
	}
	return nil
}

func validateDevice(path string, raw json.RawMessage) error {
	device, err := object(path, raw)
	if err != nil {
		return err
	}
	if err := onlyFields(path, device, deviceFields); err != nil {
		return err
	}
	if err := nameText(path+".name", device["name"]); err != nil {
		return err
	}
	if err := enumText(path+".mode", device["mode"], "light", "dark", "system"); err != nil {
		return err
	}
	for _, field := range []string{"darkTheme", "lightTheme"} {
		if _, err := patternText(path+"."+field, device[field], themeIDPattern); err != nil {
			return err
		}
	}
	if raw, ok := device["terminalTheme"]; ok {
		if _, err := patternText(path+".terminalTheme", raw, terminalThemePattern); err != nil {
			return err
		}
	}
	updatedAt, err := themeText(path+".updatedAt", device["updatedAt"], maxThemeString)
	if err != nil {
		return err
	}
	if protocol.Length(updatedAt) > maxUpdatedAt || !updatedAtPattern.MatchString(updatedAt) {
		return invalid(path+".updatedAt", "is not an RFC 3339 time")
	}
	return nil
}

// colorObject checks an object whose fields, all optional, are color
// strings.
func colorObject(path string, raw json.RawMessage, fields []string) error {
	colors, err := object(path, raw)
	if err != nil {
		return err
	}
	if err := onlyFields(path, colors, fields); err != nil {
		return err
	}
	for _, field := range slices.Sorted(maps.Keys(colors)) {
		if _, err := themeText(path+"."+field, colors[field], maxThemeString); err != nil {
			return err
		}
	}
	return nil
}

// colorMap checks an object of at most limit keys that match keys, each
// with a color string. A key is at most maxColorKey long. The length check
// runs before the pattern.
func colorMap(path string, raw json.RawMessage, keys *regexp.Regexp, limit int) error {
	colors, err := object(path, raw)
	if err != nil {
		return err
	}
	if len(colors) > limit {
		return invalid(path, fmt.Sprintf("must have at most %d keys", limit))
	}
	for _, key := range slices.Sorted(maps.Keys(colors)) {
		if len(key) > maxColorKey {
			return invalid(path, fmt.Sprintf("has a key longer than %d characters", maxColorKey))
		}
		keyPath := fmt.Sprintf("%s[%q]", path, key)
		if !keys.MatchString(key) {
			return invalid(keyPath, "is not a valid key")
		}
		if _, err := themeText(keyPath, colors[key], maxThemeString); err != nil {
			return err
		}
	}
	return nil
}

// object decodes raw as a JSON object. Fields decode into a map, since Go
// would match struct fields without case.
func object(path string, raw json.RawMessage) (map[string]json.RawMessage, error) {
	var obj map[string]json.RawMessage
	if !isKind(raw, '{') || json.Unmarshal(raw, &obj) != nil {
		return nil, invalid(path, "must be an object")
	}
	return obj, nil
}

// array decodes raw as a JSON array.
func array(path string, raw json.RawMessage) ([]json.RawMessage, error) {
	var items []json.RawMessage
	if !isKind(raw, '[') || json.Unmarshal(raw, &items) != nil {
		return nil, invalid(path, "must be an array")
	}
	return items, nil
}

// onlyFields fails on the first field, in sorted order, that is not in
// allowed.
func onlyFields(path string, obj map[string]json.RawMessage, allowed []string) error {
	for _, field := range slices.Sorted(maps.Keys(obj)) {
		if !slices.Contains(allowed, field) {
			if path == "" {
				return invalid(fmt.Sprintf("%q", field), "is not a known field")
			}
			return invalid(fmt.Sprintf("%s[%q]", path, field), "is not a known field")
		}
	}
	return nil
}

// themeText decodes raw as a string of at most maxBytes UTF-8 bytes that
// passes the charset rule. A missing field or null is not a string.
func themeText(path string, raw json.RawMessage, maxBytes int) (string, error) {
	s, ok := stringValue(raw)
	if !ok {
		return "", invalid(path, "must be a string")
	}
	if len(s) > maxBytes {
		return "", invalid(path, fmt.Sprintf("must be at most %d bytes", maxBytes))
	}
	if unsafeThemeText.MatchString(s) {
		return "", invalid(path, unsafeTextMessage)
	}
	return s, nil
}

// patternText is themeText that must also match re.
func patternText(path string, raw json.RawMessage, re *regexp.Regexp) (string, error) {
	s, err := themeText(path, raw, maxThemeString)
	if err != nil {
		return "", err
	}
	if !re.MatchString(s) {
		return "", invalid(path, "has an invalid format")
	}
	return s, nil
}

// nameText is themeText of 1 to maxThemeName characters as JavaScript
// counts them.
func nameText(path string, raw json.RawMessage) error {
	s, err := themeText(path, raw, maxThemeString)
	if err != nil {
		return err
	}
	if n := protocol.Length(s); n < 1 || n > maxThemeName {
		return invalid(path, fmt.Sprintf("must be 1 to %d characters", maxThemeName))
	}
	return nil
}

// enumText is themeText that must be one of allowed.
func enumText(path string, raw json.RawMessage, allowed ...string) error {
	s, err := themeText(path, raw, maxThemeString)
	if err != nil {
		return err
	}
	if !slices.Contains(allowed, s) {
		return invalid(path, "must be one of "+strings.Join(allowed, ", "))
	}
	return nil
}

// number decodes raw as a JSON number. A number out of float64 range
// fails, as JSON.parse makes it Infinity, which Zod refuses.
func number(path string, raw json.RawMessage) (float64, error) {
	t := trimmed(raw)
	if len(t) == 0 || (t[0] != '-' && (t[0] < '0' || t[0] > '9')) {
		return 0, invalid(path, "must be a number")
	}
	var f float64
	if json.Unmarshal(t, &f) != nil {
		return 0, invalid(path, "must be a number")
	}
	return f, nil
}

// numberBetween wants a number from lo to hi.
func numberBetween(path string, raw json.RawMessage, lo, hi float64) error {
	f, err := number(path, raw)
	if err != nil {
		return err
	}
	if f < lo || f > hi {
		return invalid(path, fmt.Sprintf("must be %v to %v", lo, hi))
	}
	return nil
}

// boolean wants true or false.
func boolean(path string, raw json.RawMessage) error {
	switch string(trimmed(raw)) {
	case "true", "false":
		return nil
	}
	return invalid(path, "must be true or false")
}

// integerBetween wants a whole number from lo to hi.
func integerBetween(path string, raw json.RawMessage, lo, hi int) error {
	f, err := number(path, raw)
	if err != nil {
		return err
	}
	if f != math.Trunc(f) || f < float64(lo) || f > float64(hi) {
		return invalid(path, fmt.Sprintf("must be a whole number from %d to %d", lo, hi))
	}
	return nil
}
