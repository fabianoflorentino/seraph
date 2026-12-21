package collector_test

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/fabianoflorentino/seraph/internal/catalog"
	"github.com/fabianoflorentino/seraph/internal/collector"
	"github.com/fabianoflorentino/seraph/internal/state"
)

var fixedNow = time.Date(2026, time.November, 18, 12, 0, 0, 0, time.UTC)

func options(extra ...collector.Option) []collector.Option {
	opts := []collector.Option{
		collector.WithRetries(0),
		collector.WithBackoff(func(int) time.Duration { return 0 }),
		collector.WithClock(func() time.Time { return fixedNow }),
	}

	return append(opts, extra...)
}

func service(slug, url, component string) catalog.Service {
	return catalog.Service{
		Slug:        slug,
		Name:        "GitHub",
		Category:    catalog.CategoryCloud,
		OfficialURL: "https://github.com",
		StatusURL:   "https://www.githubstatus.com",
		Regions:     map[string]catalog.Level{"global": catalog.LevelPrimary},
		Source: catalog.Source{
			Type:      catalog.SourceStatuspage,
			URL:       url,
			Component: component,
		},
	}
}

func statusServer(t *testing.T, body string) *httptest.Server {
	t.Helper()

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, body)
	}))
	t.Cleanup(server.Close)

	return server
}

func collectOne(t *testing.T, entry catalog.Service, extra ...collector.Option) state.Service {
	t.Helper()

	c := collector.New(nil, options(extra...)...)

	results := c.Collect(context.Background(), []catalog.Service{entry})
	if len(results) != 1 {
		t.Fatalf("results = %d, want 1", len(results))
	}

	return results[0]
}

func TestCollectorMapsStatuspageIndicators(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name      string
		indicator string
		want      state.Status
		wantError bool
	}{
		{name: "operational", indicator: "none", want: state.StatusOperational},
		{name: "minor", indicator: "minor", want: state.StatusDegraded},
		{name: "major", indicator: "major", want: state.StatusMajor},
		{name: "critical", indicator: "critical", want: state.StatusMajor},
		{name: "maintenance", indicator: "maintenance", want: state.StatusDegraded},
		{name: "unknown", indicator: "weird", want: state.StatusUnknown, wantError: true},
		{name: "empty", indicator: "", want: state.StatusUnknown, wantError: true},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			t.Parallel()

			server := statusServer(t, fmt.Sprintf(`{"status":{"indicator":%q}}`, test.indicator))
			result := collectOne(t, service("github", server.URL, ""))

			if result.Status != test.want {
				t.Errorf("Status = %q, want %q", result.Status, test.want)
			}

			if result.StatusURL != "https://www.githubstatus.com" {
				t.Errorf("StatusURL = %q, want status page", result.StatusURL)
			}

			if test.wantError {
				if result.Error == "" {
					t.Error("Error is empty, want a collection error")
				}

				if len(result.Points) != 0 {
					t.Errorf("Points = %d, want 0 on failure", len(result.Points))
				}

				return
			}

			if result.Error != "" {
				t.Errorf("Error = %q, want empty", result.Error)
			}

			if result.ObservedAt == nil || !result.ObservedAt.Equal(fixedNow) {
				t.Errorf("ObservedAt = %v, want %v", result.ObservedAt, fixedNow)
			}

			if len(result.Points) != 1 || result.Points[0].Status != test.want {
				t.Errorf("Points = %+v, want one point with %q", result.Points, test.want)
			}
		})
	}
}

func TestCollectorUsesComponentStatus(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name      string
		component string
		health    string
		want      state.Status
		wantError bool
	}{
		{name: "operational", component: "API", health: "operational", want: state.StatusOperational},
		{name: "degraded performance", component: "API", health: "degraded_performance", want: state.StatusDegraded},
		{name: "partial outage", component: "API", health: "partial_outage", want: state.StatusDegraded},
		{name: "maintenance", component: "API", health: "under_maintenance", want: state.StatusDegraded},
		{name: "major outage", component: "API", health: "major_outage", want: state.StatusMajor},
		{name: "unknown status", component: "API", health: "mystery", want: state.StatusUnknown, wantError: true},
		{name: "empty status", component: "API", health: "", want: state.StatusUnknown, wantError: true},
		{name: "missing component", component: "Web", want: state.StatusUnknown, wantError: true},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			t.Parallel()

			body := fmt.Sprintf(
				`{"status":{"indicator":"major"},"components":[{"name":"API","status":%q}]}`,
				test.health,
			)
			server := statusServer(t, body)
			result := collectOne(t, service("github", server.URL, test.component))

			if result.Status != test.want {
				t.Errorf("Status = %q, want %q", result.Status, test.want)
			}

			if (result.Error != "") != test.wantError {
				t.Errorf("Error = %q, want error %t", result.Error, test.wantError)
			}
		})
	}
}

func TestCollectorExcludesStatuspageComponents(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name        string
		exclude     []string
		body        string
		want        state.Status
		wantSummary string
	}{
		{
			name:    "retired region is ignored",
			exclude: []string{"me-south-1"},
			body: `{"status":{"indicator":"major"},"components":[
				{"name":"AWS EC2 Health: me-south-1","status":"major_outage"},
				{"name":"AWS EC2 Health: us-east-1","status":"operational"}
			],"incidents":[
				{"name":"Bahrain retired","impact":"major","status":"identified","started_at":"2026-03-02T00:00:00Z","components":[{"name":"AWS EC2 Health: me-south-1","status":"major_outage"}]}
			]}`,
			want: state.StatusOperational,
		},
		{
			name:    "real incident outside the region is kept",
			exclude: []string{"me-south-1"},
			body: `{"status":{"indicator":"major"},"components":[
				{"name":"AWS EC2 Health: me-south-1","status":"major_outage"},
				{"name":"Cloud console","status":"operational"}
			],"incidents":[
				{"name":"Bahrain retired","impact":"major","status":"identified","started_at":"2026-03-02T00:00:00Z","components":[{"name":"AWS EC2 Health: me-south-1","status":"major_outage"}]},
				{"name":"Snapshot corruption","impact":"major","status":"identified","started_at":"2026-12-17T00:00:00Z"}
			]}`,
			want:        state.StatusMajor,
			wantSummary: "Snapshot corruption",
		},
		{
			name:    "non-excluded outage still detected",
			exclude: []string{"me-south-1"},
			body: `{"status":{"indicator":"none"},"components":[
				{"name":"AWS EC2 Health: me-south-1","status":"major_outage"},
				{"name":"AWS EC2 Health: us-east-1","status":"major_outage"}
			]}`,
			want: state.StatusMajor,
		},
		{
			name:    "maintenance indicator is preserved",
			exclude: []string{"me-south-1"},
			body: `{"status":{"indicator":"maintenance"},"components":[
				{"name":"AWS EC2 Health: me-south-1","status":"major_outage"},
				{"name":"AWS EC2 Health: us-east-1","status":"operational"}
			]}`,
			want: state.StatusDegraded,
		},
		{
			name: "no exclusion falls back to the indicator",
			body: `{"status":{"indicator":"major"},"components":[
				{"name":"AWS EC2 Health: me-south-1","status":"major_outage"}
			]}`,
			want: state.StatusMajor,
		},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			t.Parallel()

			server := statusServer(t, test.body)
			entry := service("elastic", server.URL, "")
			entry.Source.ExcludeComponents = test.exclude

			result := collectOne(t, entry)

			if result.Status != test.want {
				t.Errorf("Status = %q, want %q", result.Status, test.want)
			}

			if test.wantSummary != "" {
				if result.Incident == nil {
					t.Fatalf("Incident is nil, want %q", test.wantSummary)
				}

				if result.Incident.Summary != test.wantSummary {
					t.Errorf("Incident.Summary = %q, want %q", result.Incident.Summary, test.wantSummary)
				}
			}
		})
	}
}

func TestCollectorRetriesServerErrors(t *testing.T) {
	t.Parallel()

	var attempts atomic.Int32

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		if attempts.Add(1) < 3 {
			w.WriteHeader(http.StatusServiceUnavailable)

			return
		}

		_, _ = io.WriteString(w, `{"status":{"indicator":"none"}}`)
	}))
	t.Cleanup(server.Close)

	result := collectOne(t, service("github", server.URL, ""), collector.WithRetries(2))

	if got := attempts.Load(); got != 3 {
		t.Errorf("attempts = %d, want 3", got)
	}

	if result.Status != state.StatusOperational {
		t.Errorf("Status = %q, want operational", result.Status)
	}
}

func TestCollectorStopsAfterRetryBudget(t *testing.T) {
	t.Parallel()

	var attempts atomic.Int32

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		attempts.Add(1)
		w.WriteHeader(http.StatusBadGateway)
	}))
	t.Cleanup(server.Close)

	result := collectOne(t, service("github", server.URL, ""), collector.WithRetries(2))

	if got := attempts.Load(); got != 3 {
		t.Errorf("attempts = %d, want 3", got)
	}

	if result.Status != state.StatusUnknown {
		t.Errorf("Status = %q, want unknown", result.Status)
	}

	if !strings.Contains(result.Error, "502") {
		t.Errorf("Error = %q, want HTTP 502", result.Error)
	}
}

func TestCollectorDoesNotRetryClientErrors(t *testing.T) {
	t.Parallel()

	var attempts atomic.Int32

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		attempts.Add(1)
		w.WriteHeader(http.StatusNotFound)
	}))
	t.Cleanup(server.Close)

	result := collectOne(t, service("github", server.URL, ""), collector.WithRetries(2))

	if got := attempts.Load(); got != 1 {
		t.Errorf("attempts = %d, want 1", got)
	}

	if result.Status != state.StatusUnknown {
		t.Errorf("Status = %q, want unknown", result.Status)
	}

	if !strings.Contains(result.Error, "404") {
		t.Errorf("Error = %q, want HTTP 404", result.Error)
	}
}

func TestCollectorDescribesHTTPErrors(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name string
		code int
		want string
	}{
		{name: "forbidden", code: http.StatusForbidden, want: "403 Forbidden: the source blocks automated access"},
		{name: "unauthorized", code: http.StatusUnauthorized, want: "401 Unauthorized: the source requires authentication"},
		{name: "not found", code: http.StatusNotFound, want: "404 Not Found: the source endpoint was not found"},
		{name: "rate limited", code: http.StatusTooManyRequests, want: "429 Too Many Requests: the source rate-limited the request"},
		{name: "server error", code: http.StatusBadGateway, want: "502 Bad Gateway"},
		{name: "unknown code", code: 599, want: "HTTP 599"},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			t.Parallel()

			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.WriteHeader(test.code)
			}))
			t.Cleanup(server.Close)

			result := collectOne(t, service("cielo", server.URL, ""))

			if result.Status != state.StatusUnknown {
				t.Errorf("Status = %q, want unknown", result.Status)
			}

			if !strings.Contains(result.Error, test.want) {
				t.Errorf("Error = %q, want it to contain %q", result.Error, test.want)
			}
		})
	}
}

func TestCollectorHandlesInvalidPayloads(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name    string
		body    string
		wantErr string
	}{
		{name: "invalid json", body: "not json", wantErr: "decode status page"},
		{name: "too large", body: strings.Repeat(" ", (2<<20)+1), wantErr: "too large"},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			t.Parallel()

			server := statusServer(t, test.body)
			result := collectOne(t, service("github", server.URL, ""))

			if result.Status != state.StatusUnknown {
				t.Errorf("Status = %q, want unknown", result.Status)
			}

			if !strings.Contains(result.Error, test.wantErr) {
				t.Errorf("Error = %q, want %q", result.Error, test.wantErr)
			}
		})
	}
}

func TestCollectorHonorsTimeout(t *testing.T) {
	t.Parallel()

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		time.Sleep(100 * time.Millisecond)
		_, _ = io.WriteString(w, `{"status":{"indicator":"none"}}`)
	}))
	t.Cleanup(server.Close)

	result := collectOne(t, service("github", server.URL, ""), collector.WithTimeout(10*time.Millisecond))

	if result.Status != state.StatusUnknown {
		t.Errorf("Status = %q, want unknown", result.Status)
	}

	if result.Error == "" {
		t.Error("Error is empty, want a timeout error")
	}
}

func TestCollectorRejectsUnsupportedSource(t *testing.T) {
	t.Parallel()

	entry := service("github", "https://example.com/status", "")
	entry.Source.Type = catalog.SourceType("mystery")

	result := collectOne(t, entry)

	if result.Status != state.StatusUnknown {
		t.Errorf("Status = %q, want unknown", result.Status)
	}

	if !strings.Contains(result.Error, "not implemented") {
		t.Errorf("Error = %q, want unimplemented source message", result.Error)
	}
}

func TestCollectorStopsWhenContextIsCanceled(t *testing.T) {
	t.Parallel()

	ctx, cancel := context.WithCancel(context.Background())
	cancel()

	c := collector.New(nil, options()...)
	results := c.Collect(ctx, []catalog.Service{service("github", "https://example.com/status", "")})

	if len(results) != 1 {
		t.Fatalf("results = %d, want 1", len(results))
	}

	if results[0].Status != state.StatusUnknown {
		t.Errorf("Status = %q, want unknown", results[0].Status)
	}

	if results[0].Error == "" {
		t.Error("Error is empty, want a cancellation error")
	}
}

func TestCollectorReportsStatuspageIncident(t *testing.T) {
	t.Parallel()

	started := func(value string) *time.Time {
		parsed, err := time.Parse(time.RFC3339, value)
		if err != nil {
			t.Fatalf("parse %q: %v", value, err)
		}

		return &parsed
	}

	tests := []struct {
		name      string
		component string
		body      string
		want      *state.Incident
	}{
		{
			name: "most severe impact with earliest start and deduped scope",
			body: `{"status":{"indicator":"major"},"incidents":[
				{"name":"minor recent","impact":"minor","status":"identified","started_at":"2026-11-20T00:00:00Z","components":[{"name":"API","status":"degraded_performance"}]},
				{"name":"major old","impact":"major","status":"identified","started_at":"2026-11-10T00:00:00Z","components":[{"name":"Workers","status":"degraded_performance"},{"name":"Workers","status":"degraded_performance"},{"name":"Queues","status":"degraded_performance"}]},
				{"name":"major new","impact":"major","status":"monitoring","started_at":"2026-11-25T00:00:00Z"}
			]}`,
			want: &state.Incident{
				Summary:    "major old",
				Impact:     "major",
				StartedAt:  started("2026-11-10T00:00:00Z"),
				Components: []string{"Workers", "Queues"},
			},
		},
		{
			name: "resolved incident is ignored",
			body: `{"status":{"indicator":"major"},"incidents":[
				{"name":"resolved","impact":"critical","status":"resolved","started_at":"2026-11-01T00:00:00Z"},
				{"name":"active","impact":"minor","status":"identified","started_at":"2026-11-24T00:00:00Z","components":[{"name":"claude.ai","status":"degraded_performance"}]}
			]}`,
			want: &state.Incident{
				Summary:    "active",
				Impact:     "minor",
				StartedAt:  started("2026-11-24T00:00:00Z"),
				Components: []string{"claude.ai"},
			},
		},
		{
			name: "shortlink becomes the incident url",
			body: `{"status":{"indicator":"minor"},"incidents":[
				{"name":"linked","impact":"minor","status":"identified","started_at":"2026-11-18T00:00:00Z","shortlink":"https://stspg.io/abc"}
			]}`,
			want: &state.Incident{
				Summary:   "linked",
				Impact:    "minor",
				URL:       "https://stspg.io/abc",
				StartedAt: started("2026-11-18T00:00:00Z"),
			},
		},
		{
			name:      "component scope still reports the incident",
			component: "API",
			body: `{"status":{"indicator":"minor"},"components":[{"name":"API","status":"degraded_performance"}],"incidents":[
				{"name":"API degradation","impact":"minor","status":"identified","started_at":"2026-11-18T00:00:00Z"}
			]}`,
			want: &state.Incident{
				Summary:   "API degradation",
				Impact:    "minor",
				StartedAt: started("2026-11-18T00:00:00Z"),
			},
		},
		{
			name: "invalid start time is omitted",
			body: `{"status":{"indicator":"minor"},"incidents":[
				{"name":"no clock","impact":"minor","status":"identified","started_at":"not-a-time"}
			]}`,
			want: &state.Incident{Summary: "no clock", Impact: "minor"},
		},
		{
			name: "operational status omits the incident",
			body: `{"status":{"indicator":"none"},"incidents":[
				{"name":"leftover","impact":"major","status":"identified","started_at":"2026-11-10T00:00:00Z"}
			]}`,
			want: nil,
		},
		{
			name: "informational incidents are ignored",
			body: `{"status":{"indicator":"minor"},"incidents":[
				{"name":"notice","impact":"none","status":"identified","started_at":"2026-11-10T00:00:00Z"}
			]}`,
			want: nil,
		},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			t.Parallel()

			server := statusServer(t, test.body)
			result := collectOne(t, service("github", server.URL, test.component))

			if test.want == nil {
				if result.Incident != nil {
					t.Fatalf("Incident = %+v, want nil", result.Incident)
				}

				return
			}

			if result.Incident == nil {
				t.Fatalf("Incident is nil, want %+v", test.want)
			}

			if result.Incident.Summary != test.want.Summary {
				t.Errorf("Summary = %q, want %q", result.Incident.Summary, test.want.Summary)
			}

			if result.Incident.Kind != test.want.Kind {
				t.Errorf("Kind = %q, want %q", result.Incident.Kind, test.want.Kind)
			}

			if result.Incident.URL != test.want.URL {
				t.Errorf("URL = %q, want %q", result.Incident.URL, test.want.URL)
			}

			if result.Incident.Impact != test.want.Impact {
				t.Errorf("Impact = %q, want %q", result.Incident.Impact, test.want.Impact)
			}

			if (result.Incident.StartedAt == nil) != (test.want.StartedAt == nil) {
				t.Fatalf("StartedAt = %v, want %v", result.Incident.StartedAt, test.want.StartedAt)
			}

			if result.Incident.StartedAt != nil && !result.Incident.StartedAt.Equal(*test.want.StartedAt) {
				t.Errorf("StartedAt = %v, want %v", result.Incident.StartedAt, test.want.StartedAt)
			}

			if (result.Incident.EndsAt == nil) != (test.want.EndsAt == nil) {
				t.Fatalf("EndsAt = %v, want %v", result.Incident.EndsAt, test.want.EndsAt)
			}

			if result.Incident.EndsAt != nil && !result.Incident.EndsAt.Equal(*test.want.EndsAt) {
				t.Errorf("EndsAt = %v, want %v", result.Incident.EndsAt, test.want.EndsAt)
			}

			if !reflect.DeepEqual(result.Incident.Components, test.want.Components) {
				t.Errorf("Components = %v, want %v", result.Incident.Components, test.want.Components)
			}
		})
	}
}

func TestCollectorReportsStatuspageMaintenance(t *testing.T) {
	t.Parallel()

	started := func(value string) *time.Time {
		parsed, err := time.Parse(time.RFC3339, value)
		if err != nil {
			t.Fatalf("parse %q: %v", value, err)
		}

		return &parsed
	}

	tests := []struct {
		name      string
		component string
		body      string
		want      *state.Incident
	}{
		{
			name: "in progress maintenance",
			body: `{"status":{"indicator":"maintenance"},"scheduled_maintenances":[
				{"name":"Database upgrade","status":"in_progress","impact":"maintenance","scheduled_for":"2026-11-18T10:00:00Z","scheduled_until":"2026-11-18T14:00:00Z","shortlink":"https://stspg.io/m1","components":[{"name":"Database","status":"under_maintenance"}]}
			]}`,
			want: &state.Incident{
				Kind:       "maintenance",
				Summary:    "Database upgrade",
				Impact:     "maintenance",
				URL:        "https://stspg.io/m1",
				StartedAt:  started("2026-11-18T10:00:00Z"),
				EndsAt:     started("2026-11-18T14:00:00Z"),
				Components: []string{"Database"},
			},
		},
		{
			name: "scheduled window covering now",
			body: `{"status":{"indicator":"maintenance"},"scheduled_maintenances":[
				{"name":"Network window","status":"scheduled","scheduled_for":"2026-11-18T11:00:00Z","scheduled_until":"2026-11-18T13:00:00Z"}
			]}`,
			want: &state.Incident{
				Kind:      "maintenance",
				Summary:   "Network window",
				Impact:    "maintenance",
				StartedAt: started("2026-11-18T11:00:00Z"),
				EndsAt:    started("2026-11-18T13:00:00Z"),
			},
		},
		{
			name: "completed maintenance is ignored",
			body: `{"status":{"indicator":"maintenance"},"scheduled_maintenances":[
				{"name":"Done","status":"completed","scheduled_for":"2026-11-18T10:00:00Z","scheduled_until":"2026-11-18T14:00:00Z"}
			]}`,
			want: nil,
		},
		{
			name: "expired maintenance is ignored",
			body: `{"status":{"indicator":"maintenance"},"scheduled_maintenances":[
				{"name":"Old","status":"scheduled","scheduled_for":"2026-11-18T08:00:00Z","scheduled_until":"2026-11-18T09:00:00Z"}
			]}`,
			want: nil,
		},
		{
			name: "earliest active maintenance wins",
			body: `{"status":{"indicator":"maintenance"},"scheduled_maintenances":[
				{"name":"Later","status":"in_progress","scheduled_for":"2026-11-18T11:00:00Z"},
				{"name":"Earlier","status":"in_progress","scheduled_for":"2026-11-18T09:00:00Z"}
			]}`,
			want: &state.Incident{
				Kind:      "maintenance",
				Summary:   "Earlier",
				Impact:    "maintenance",
				StartedAt: started("2026-11-18T09:00:00Z"),
			},
		},
		{
			name:      "degraded component falls back to maintenance",
			component: "Database",
			body: `{"status":{"indicator":"none"},"components":[{"name":"Database","status":"under_maintenance"}],"scheduled_maintenances":[
				{"name":"Database upgrade","status":"in_progress","scheduled_for":"2026-11-18T10:00:00Z"}
			]}`,
			want: &state.Incident{
				Kind:      "maintenance",
				Summary:   "Database upgrade",
				Impact:    "maintenance",
				StartedAt: started("2026-11-18T10:00:00Z"),
			},
		},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			t.Parallel()

			server := statusServer(t, test.body)
			result := collectOne(t, service("github", server.URL, test.component))

			if result.Status != state.StatusDegraded {
				t.Errorf("Status = %q, want degraded", result.Status)
			}

			if test.want == nil {
				if result.Incident != nil {
					t.Fatalf("Incident = %+v, want nil", result.Incident)
				}

				return
			}

			if result.Incident == nil {
				t.Fatalf("Incident is nil, want %+v", test.want)
			}

			if result.Incident.Kind != test.want.Kind ||
				result.Incident.Summary != test.want.Summary ||
				result.Incident.Impact != test.want.Impact ||
				result.Incident.URL != test.want.URL {
				t.Errorf("Incident = %+v, want %+v", result.Incident, test.want)
			}

			if (result.Incident.StartedAt == nil) != (test.want.StartedAt == nil) ||
				(result.Incident.StartedAt != nil && !result.Incident.StartedAt.Equal(*test.want.StartedAt)) {
				t.Errorf("StartedAt = %v, want %v", result.Incident.StartedAt, test.want.StartedAt)
			}

			if (result.Incident.EndsAt == nil) != (test.want.EndsAt == nil) ||
				(result.Incident.EndsAt != nil && !result.Incident.EndsAt.Equal(*test.want.EndsAt)) {
				t.Errorf("EndsAt = %v, want %v", result.Incident.EndsAt, test.want.EndsAt)
			}

			if !reflect.DeepEqual(result.Incident.Components, test.want.Components) {
				t.Errorf("Components = %v, want %v", result.Incident.Components, test.want.Components)
			}
		})
	}
}

func TestCollectorReportsIncidentUpdates(t *testing.T) {
	t.Parallel()

	at := func(value string) *time.Time {
		parsed, err := time.Parse(time.RFC3339, value)
		if err != nil {
			t.Fatalf("parse %q: %v", value, err)
		}

		return &parsed
	}

	tests := []struct {
		name string
		body string
		want []state.IncidentUpdate
	}{
		{
			name: "keeps five newest, newest first",
			body: `{"status":{"indicator":"minor"},"incidents":[{"name":"x","impact":"minor","status":"identified","started_at":"2026-11-18T01:00:00Z","incident_updates":[
				{"status":"investigating","body":"one","created_at":"2026-11-18T01:00:00Z"},
				{"status":"identified","body":"two","created_at":"2026-11-18T02:00:00Z"},
				{"status":"monitoring","body":"three","created_at":"2026-11-18T03:00:00Z"},
				{"status":"monitoring","body":"four","created_at":"2026-11-18T04:00:00Z"},
				{"status":"monitoring","body":"five","created_at":"2026-11-18T05:00:00Z"},
				{"status":"monitoring","body":"six","created_at":"2026-11-18T06:00:00Z"}
			]}]}`,
			want: []state.IncidentUpdate{
				{Status: "monitoring", Body: "six", At: at("2026-11-18T06:00:00Z")},
				{Status: "monitoring", Body: "five", At: at("2026-11-18T05:00:00Z")},
				{Status: "monitoring", Body: "four", At: at("2026-11-18T04:00:00Z")},
				{Status: "monitoring", Body: "three", At: at("2026-11-18T03:00:00Z")},
				{Status: "identified", Body: "two", At: at("2026-11-18T02:00:00Z")},
			},
		},
		{
			name: "skips updates without body or status",
			body: `{"status":{"indicator":"minor"},"incidents":[{"name":"x","impact":"minor","status":"identified","incident_updates":[
				{"status":"","body":"","created_at":"2026-11-18T01:00:00Z"},
				{"status":"identified","body":"real","created_at":"2026-11-18T02:00:00Z"}
			]}]}`,
			want: []state.IncidentUpdate{
				{Status: "identified", Body: "real", At: at("2026-11-18T02:00:00Z")},
			},
		},
		{
			name: "invalid time sorts last",
			body: `{"status":{"indicator":"minor"},"incidents":[{"name":"x","impact":"minor","status":"identified","incident_updates":[
				{"status":"identified","body":"bad clock","created_at":"not-a-time"},
				{"status":"identified","body":"good clock","created_at":"2026-11-18T02:00:00Z"}
			]}]}`,
			want: []state.IncidentUpdate{
				{Status: "identified", Body: "good clock", At: at("2026-11-18T02:00:00Z")},
				{Status: "identified", Body: "bad clock"},
			},
		},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			t.Parallel()

			server := statusServer(t, test.body)
			result := collectOne(t, service("github", server.URL, ""))

			if result.Incident == nil {
				t.Fatal("Incident is nil")
			}

			if len(result.Incident.Updates) != len(test.want) {
				t.Fatalf("Updates = %d, want %d", len(result.Incident.Updates), len(test.want))
			}

			for index, want := range test.want {
				got := result.Incident.Updates[index]

				if got.Status != want.Status || got.Body != want.Body {
					t.Errorf("Updates[%d] = %+v, want %+v", index, got, want)
				}

				if (got.At == nil) != (want.At == nil) ||
					(got.At != nil && !got.At.Equal(*want.At)) {
					t.Errorf("Updates[%d].At = %v, want %v", index, got.At, want.At)
				}
			}
		})
	}
}

func TestCollectorReportsUpcomingMaintenance(t *testing.T) {
	t.Parallel()

	start := func(value string) *time.Time {
		parsed, err := time.Parse(time.RFC3339, value)
		if err != nil {
			t.Fatalf("parse %q: %v", value, err)
		}

		return &parsed
	}

	body := `{"status":{"indicator":"none"},"scheduled_maintenances":[
		{"name":"W3","status":"scheduled","scheduled_for":"2026-11-21T10:00:00Z"},
		{"name":"W1","status":"scheduled","scheduled_for":"2026-11-19T10:00:00Z","scheduled_until":"2026-11-19T12:00:00Z","shortlink":"https://stspg.io/w1","components":[{"name":"API","status":"under_maintenance"}]},
		{"name":"W4","status":"scheduled","scheduled_for":"2026-11-22T10:00:00Z"},
		{"name":"Past","status":"scheduled","scheduled_for":"2026-11-17T10:00:00Z"},
		{"name":"Done","status":"completed","scheduled_for":"2026-11-23T10:00:00Z"},
		{"name":"W2","status":"scheduled","scheduled_for":"2026-11-20T10:00:00Z"}
	]}`

	server := statusServer(t, body)
	result := collectOne(t, service("github", server.URL, ""))

	if result.Status != state.StatusOperational {
		t.Errorf("Status = %q, want operational", result.Status)
	}

	if result.Source != "statuspage" {
		t.Errorf("Source = %q, want statuspage", result.Source)
	}

	want := []string{"W1", "W2", "W3"}

	if len(result.Upcoming) != len(want) {
		t.Fatalf("Upcoming = %d, want %d", len(result.Upcoming), len(want))
	}

	for index, name := range want {
		if result.Upcoming[index].Summary != name {
			t.Errorf("Upcoming[%d] = %q, want %q", index, result.Upcoming[index].Summary, name)
		}
	}

	soonest := result.Upcoming[0]
	if soonest.URL != "https://stspg.io/w1" {
		t.Errorf("URL = %q, want maintenance shortlink", soonest.URL)
	}

	if soonest.StartsAt == nil || !soonest.StartsAt.Equal(*start("2026-11-19T10:00:00Z")) {
		t.Errorf("StartsAt = %v, want 2026-11-19T10:00:00Z", soonest.StartsAt)
	}

	if soonest.EndsAt == nil || !soonest.EndsAt.Equal(*start("2026-11-19T12:00:00Z")) {
		t.Errorf("EndsAt = %v, want 2026-11-19T12:00:00Z", soonest.EndsAt)
	}

	if !reflect.DeepEqual(soonest.Components, []string{"API"}) {
		t.Errorf("Components = %v, want [API]", soonest.Components)
	}
}

func TestCollectorPreservesOrderAndIsolatesFailures(t *testing.T) {
	t.Parallel()

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/ok" {
			_, _ = io.WriteString(w, `{"status":{"indicator":"none"}}`)

			return
		}

		w.WriteHeader(http.StatusInternalServerError)
	}))
	t.Cleanup(server.Close)

	services := []catalog.Service{
		service("alpha", server.URL+"/ok", ""),
		service("beta", server.URL+"/fail", ""),
		service("gamma", server.URL+"/ok", ""),
	}

	c := collector.New(nil, options(collector.WithConcurrency(2))...)
	results := c.Collect(context.Background(), services)

	if len(results) != len(services) {
		t.Fatalf("results = %d, want %d", len(results), len(services))
	}

	for index, slug := range []string{"alpha", "beta", "gamma"} {
		if results[index].Slug != slug {
			t.Errorf("results[%d].Slug = %q, want %q", index, results[index].Slug, slug)
		}
	}

	if results[0].Status != state.StatusOperational || results[2].Status != state.StatusOperational {
		t.Errorf("healthy statuses = %q, %q, want operational", results[0].Status, results[2].Status)
	}

	if results[1].Status != state.StatusUnknown || results[1].Error == "" {
		t.Errorf("failed result = %+v, want unknown with error", results[1])
	}

	if results[1].Name != "GitHub" ||
		results[1].OfficialURL != "https://github.com" ||
		results[1].StatusURL != "https://www.githubstatus.com" {
		t.Errorf("failure metadata = %+v, want catalog metadata preserved", results[1])
	}
}
