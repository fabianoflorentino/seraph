package collector_test

import (
	"io"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/fabianoflorentino/seraph/internal/catalog"
	"github.com/fabianoflorentino/seraph/internal/collector"
	"github.com/fabianoflorentino/seraph/internal/state"
)

func probeServer(t *testing.T, status int) *httptest.Server {
	t.Helper()

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(status)
	}))
	t.Cleanup(server.Close)

	return server
}

func TestCollectorMapsProbeResponses(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name      string
		status    int
		want      state.Status
		wantError bool
	}{
		{name: "ok", status: http.StatusOK, want: state.StatusOperational},
		{name: "no content", status: http.StatusNoContent, want: state.StatusOperational},
		{name: "bad request", status: http.StatusBadRequest, want: state.StatusUnknown, wantError: true},
		{name: "unauthorized", status: http.StatusUnauthorized, want: state.StatusUnknown, wantError: true},
		{name: "forbidden", status: http.StatusForbidden, want: state.StatusUnknown, wantError: true},
		{name: "not found", status: http.StatusNotFound, want: state.StatusUnknown, wantError: true},
		{name: "server error", status: http.StatusInternalServerError, want: state.StatusDegraded},
		{name: "service unavailable", status: http.StatusServiceUnavailable, want: state.StatusDegraded},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			t.Parallel()

			server := probeServer(t, test.status)
			result := collectOne(t, typedService(server.URL, catalog.SourceProbe, "", ""))

			if result.Status != test.want {
				t.Errorf("Status = %q, want %q", result.Status, test.want)
			}

			if (result.Error != "") != test.wantError {
				t.Errorf("Error = %q, want error %t", result.Error, test.wantError)
			}
		})
	}
}

func TestCollectorProbeRecordsLatency(t *testing.T) {
	t.Parallel()

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		time.Sleep(5 * time.Millisecond)
		_, _ = io.WriteString(w, "ok")
	}))
	t.Cleanup(server.Close)

	result := collectOne(t, typedService(server.URL, catalog.SourceProbe, "", ""))

	if result.Status != state.StatusOperational {
		t.Fatalf("Status = %q, want operational", result.Status)
	}

	if result.LatencyMS <= 0 {
		t.Errorf("LatencyMS = %d, want a positive measurement", result.LatencyMS)
	}
}

func TestCollectorProbeFollowsRedirects(t *testing.T) {
	t.Parallel()

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/health" {
			_, _ = io.WriteString(w, "ok")

			return
		}

		http.Redirect(w, r, "/health", http.StatusFound)
	}))
	t.Cleanup(server.Close)

	result := collectOne(t, typedService(server.URL, catalog.SourceProbe, "", ""))

	if result.Status != state.StatusOperational {
		t.Errorf("Status = %q, want operational", result.Status)
	}
}

func TestCollectorProbeDoesNotRetryServerErrors(t *testing.T) {
	t.Parallel()

	var attempts atomic.Int32

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		attempts.Add(1)
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	t.Cleanup(server.Close)

	result := collectOne(t, typedService(server.URL, catalog.SourceProbe, "", ""), collector.WithRetries(2))

	if got := attempts.Load(); got != 1 {
		t.Errorf("attempts = %d, want 1", got)
	}

	if result.Status != state.StatusDegraded {
		t.Errorf("Status = %q, want degraded", result.Status)
	}
}

func TestCollectorProbeRetriesRateLimits(t *testing.T) {
	t.Parallel()

	var attempts atomic.Int32

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		if attempts.Add(1) < 3 {
			w.WriteHeader(http.StatusTooManyRequests)

			return
		}

		w.WriteHeader(http.StatusNoContent)
	}))
	t.Cleanup(server.Close)

	result := collectOne(t, typedService(server.URL, catalog.SourceProbe, "", ""), collector.WithRetries(2))

	if got := attempts.Load(); got != 3 {
		t.Errorf("attempts = %d, want 3", got)
	}

	if result.Status != state.StatusOperational {
		t.Errorf("Status = %q, want operational", result.Status)
	}
}

func TestCollectorProbeStopsAfterRetryBudget(t *testing.T) {
	t.Parallel()

	var attempts atomic.Int32

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		attempts.Add(1)
		w.WriteHeader(http.StatusTooManyRequests)
	}))
	t.Cleanup(server.Close)

	result := collectOne(t, typedService(server.URL, catalog.SourceProbe, "", ""), collector.WithRetries(2))

	if got := attempts.Load(); got != 3 {
		t.Errorf("attempts = %d, want 3", got)
	}

	if result.Status != state.StatusUnknown {
		t.Errorf("Status = %q, want unknown", result.Status)
	}

	if result.Error == "" {
		t.Error("Error is empty, want a rate limit error")
	}
}

func TestCollectorProbeHonorsTimeout(t *testing.T) {
	t.Parallel()

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		time.Sleep(100 * time.Millisecond)
		_, _ = io.WriteString(w, "ok")
	}))
	t.Cleanup(server.Close)

	result := collectOne(
		t,
		typedService(server.URL, catalog.SourceProbe, "", ""),
		collector.WithTimeout(10*time.Millisecond),
	)

	if result.Status != state.StatusUnknown {
		t.Errorf("Status = %q, want unknown", result.Status)
	}

	if result.Error == "" {
		t.Error("Error is empty, want a timeout error")
	}
}
