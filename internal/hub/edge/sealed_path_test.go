package edge

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

// The service worker answers /_sealed/ for media elements. A request that
// reaches the hub there had no worker in the way. It gets 404 and never
// the web app, so a page cannot load in place of a video.
func TestSealedPathsStayOnHub(t *testing.T) {
	web := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte("web"))
	})
	e := New(Options{Static: web})
	tests := []struct {
		path   string
		status int
		body   string
	}{
		{"/_sealed/9f86d081884c7d659a2feaa0c55ad015/demo.mp4", http.StatusNotFound, "Not found"},
		{"/_sealed/", http.StatusNotFound, "Not found"},
		{"/_sealed", http.StatusNotFound, "Not found"},
		// The old POST /file/ticket route is gone. Tickets come from the
		// file:ticket hub request on channel H.
		{"/file/ticket", http.StatusNotFound, "Not found"},
		{"/_sealedx", http.StatusOK, "web"},
		// The user document routes are gone. The web app takes the path.
		{"/user/settings", http.StatusOK, "web"},
	}
	for _, tt := range tests {
		rec := httptest.NewRecorder()
		e.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, tt.path, nil))
		if rec.Code != tt.status || rec.Body.String() != tt.body {
			t.Errorf("GET %s = %d %q, want %d %q", tt.path, rec.Code, rec.Body.String(), tt.status, tt.body)
		}
	}
}
