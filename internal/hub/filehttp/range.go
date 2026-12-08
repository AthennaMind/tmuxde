package filehttp

import (
	"strconv"
	"strings"
)

// parseRange reads a Range header over size bytes, as RFC 9110 has it.
// start and end bound the range, end excluded. valid is false for a
// header to ignore: another unit, more than one range or bad syntax. ok is
// false for a valid range that does not fit, which is a 416.
func parseRange(header string, size int64) (start, end int64, valid, ok bool) {
	unit, spec, found := strings.Cut(header, "=")
	if !found || !strings.EqualFold(strings.TrimSpace(unit), "bytes") {
		return 0, 0, false, false
	}
	spec = strings.TrimSpace(spec)
	if strings.Contains(spec, ",") {
		return 0, 0, false, false
	}
	first, last, found := strings.Cut(spec, "-")
	if !found {
		return 0, 0, false, false
	}
	if first == "" {
		// A suffix range: the last n bytes.
		n, err := digits(last)
		if err != nil {
			return 0, 0, false, false
		}
		if n == 0 || size == 0 {
			return 0, 0, true, false
		}
		return max(size-n, 0), size, true, true
	}
	start, err := digits(first)
	if err != nil {
		return 0, 0, false, false
	}
	end = size
	if last != "" {
		l, err := digits(last)
		if err != nil || l < start {
			return 0, 0, false, false
		}
		end = min(l, size-1) + 1
	}
	if start >= size {
		return 0, 0, true, false
	}
	return start, end, true, true
}

// digits parses a run of ASCII digits. Numbers too big for int64
// saturate, so a huge start is past the end and a huge end is clamped.
func digits(s string) (int64, error) {
	if s == "" || strings.Trim(s, "0123456789") != "" {
		return 0, strconv.ErrSyntax
	}
	n, err := strconv.ParseInt(s, 10, 64)
	if err != nil {
		return 1<<63 - 1, nil
	}
	return n, nil
}
