package collector

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/fabianoflorentino/seraph/internal/catalog"
	"github.com/fabianoflorentino/seraph/internal/state"
)

const maxBodyBytes = 2 << 20

type httpError struct {
	code int
}

func (e *httpError) Error() string {
	status := http.StatusText(e.code)
	if status == "" {
		return fmt.Sprintf("HTTP %d", e.code)
	}

	if hint := httpStatusHint(e.code); hint != "" {
		return fmt.Sprintf("HTTP %d %s: %s", e.code, status, hint)
	}

	return fmt.Sprintf("HTTP %d %s", e.code, status)
}

// httpStatusHint returns a short, actionable explanation for statuses the
// dashboard treats as unexpected, so the error note reads clearly to operators.
func httpStatusHint(code int) string {
	switch code {
	case http.StatusUnauthorized:
		return "the source requires authentication"
	case http.StatusForbidden:
		return "the source blocks automated access"
	case http.StatusNotFound:
		return "the source endpoint was not found"
	case http.StatusTooManyRequests:
		return "the source rate-limited the request"
	default:
		return ""
	}
}

type statuspageComponent struct {
	Name   string `json:"name"`
	Status string `json:"status"`
}

type statuspageIncident struct {
	Name            string                `json:"name"`
	Impact          string                `json:"impact"`
	Status          string                `json:"status"`
	StartedAt       string                `json:"started_at"`
	Shortlink       string                `json:"shortlink"`
	Components      []statuspageComponent `json:"components"`
	IncidentUpdates []statuspageUpdate    `json:"incident_updates"`
}

type statuspageMaintenance struct {
	Name            string                `json:"name"`
	Status          string                `json:"status"`
	Impact          string                `json:"impact"`
	ScheduledFor    string                `json:"scheduled_for"`
	ScheduledUntil  string                `json:"scheduled_until"`
	Shortlink       string                `json:"shortlink"`
	Components      []statuspageComponent `json:"components"`
	IncidentUpdates []statuspageUpdate    `json:"incident_updates"`
}

type statuspageUpdate struct {
	Status    string `json:"status"`
	Body      string `json:"body"`
	CreatedAt string `json:"created_at"`
}

type statuspageSummary struct {
	Status struct {
		Indicator   string `json:"indicator"`
		Description string `json:"description"`
	} `json:"status"`
	Components            []statuspageComponent   `json:"components"`
	Incidents             []statuspageIncident    `json:"incidents"`
	ScheduledMaintenances []statuspageMaintenance `json:"scheduled_maintenances"`
}

func (c *Collector) fetchStatuspage(ctx context.Context, source catalog.Source) (observation, error) {
	ctx, cancel := context.WithTimeout(ctx, c.timeout)
	defer cancel()

	request, err := http.NewRequestWithContext(ctx, http.MethodGet, source.URL, nil)
	if err != nil {
		return observation{}, fmt.Errorf("build status page request: %w", err)
	}

	request.Header.Set("Accept", "application/json")
	request.Header.Set("User-Agent", c.userAgent)

	start := time.Now()

	response, err := c.client.Do(request)
	if err != nil {
		return observation{}, fmt.Errorf("request status page: %w", err)
	}

	defer func() { _ = response.Body.Close() }()

	latency := time.Since(start)

	if response.StatusCode != http.StatusOK {
		return observation{}, &httpError{code: response.StatusCode}
	}

	body, err := io.ReadAll(io.LimitReader(response.Body, maxBodyBytes+1))
	if err != nil {
		return observation{}, fmt.Errorf("read status page: %w", err)
	}

	if len(body) > maxBodyBytes {
		return observation{}, errors.New("status page response is too large")
	}

	var summary statuspageSummary
	if err := json.Unmarshal(body, &summary); err != nil {
		return observation{}, fmt.Errorf("decode status page: %w", err)
	}

	status, incident, upcoming, err := parseStatuspage(summary, source.Component, c.now().UTC())
	if err != nil {
		return observation{}, err
	}

	return observation{status: status, latency: latency, incident: incident, upcoming: upcoming}, nil
}

func parseStatuspage(summary statuspageSummary, component string, now time.Time) (state.Status, *state.Incident, []state.Maintenance, error) {
	status, err := statuspageStatus(summary, component)
	if err != nil {
		return state.StatusUnknown, nil, nil, err
	}

	upcoming := upcomingMaintenance(summary.ScheduledMaintenances, now)

	if status != state.StatusDegraded && status != state.StatusMajor {
		return status, nil, upcoming, nil
	}

	indicator := strings.ToLower(strings.TrimSpace(summary.Status.Indicator))
	if indicator == "maintenance" {
		return status, currentMaintenance(summary.ScheduledMaintenances, now), upcoming, nil
	}

	if incident := currentIncident(summary.Incidents); incident != nil {
		return status, incident, upcoming, nil
	}

	return status, currentMaintenance(summary.ScheduledMaintenances, now), upcoming, nil
}

func statuspageStatus(summary statuspageSummary, component string) (state.Status, error) {
	if name := strings.TrimSpace(component); name != "" {
		for _, candidate := range summary.Components {
			if candidate.Name == name {
				return componentStatus(candidate.Status)
			}
		}

		return state.StatusUnknown, fmt.Errorf("component %q not found", name)
	}

	indicator := strings.ToLower(strings.TrimSpace(summary.Status.Indicator))

	switch indicator {
	case "none":
		return state.StatusOperational, nil
	case "minor":
		return state.StatusDegraded, nil
	case "major", "critical":
		return state.StatusMajor, nil
	case "maintenance":
		return state.StatusDegraded, nil
	case "":
		return state.StatusUnknown, errors.New("status page has no status indicator")
	default:
		return state.StatusUnknown, fmt.Errorf("unknown status indicator %q", indicator)
	}
}

// currentIncident picks the active incident that best explains the current
// status: the most severe impact, breaking ties by the earliest start so the
// dashboard reports the longest-running problem at that severity.
func currentIncident(incidents []statuspageIncident) *state.Incident {
	best := -1
	bestRank := 0

	for index, incident := range incidents {
		if isResolved(incident) {
			continue
		}

		rank := impactRank(incident.Impact)
		if rank == 0 {
			continue
		}

		switch {
		case rank > bestRank:
			best, bestRank = index, rank
		case rank == bestRank && best >= 0 && earlier(incident, incidents[best]):
			best = index
		}
	}

	if best < 0 {
		return nil
	}

	return incidentFrom(incidents[best])
}

func incidentFrom(incident statuspageIncident) *state.Incident {
	return &state.Incident{
		Summary:    strings.TrimSpace(incident.Name),
		Impact:     strings.ToLower(strings.TrimSpace(incident.Impact)),
		URL:        strings.TrimSpace(incident.Shortlink),
		StartedAt:  incidentStart(incident.StartedAt),
		Components: incidentComponentNames(incident.Components),
		Updates:    incidentUpdatesFrom(incident.IncidentUpdates),
	}
}

// currentMaintenance picks the in-progress maintenance, breaking ties by the
// earliest start so the dashboard reports the longest-running window.
func currentMaintenance(maintenances []statuspageMaintenance, now time.Time) *state.Incident {
	best := -1

	var bestStart *time.Time

	for index, maintenance := range maintenances {
		if !maintenanceActive(maintenance, now) {
			continue
		}

		start := incidentStart(maintenance.ScheduledFor)

		switch {
		case best < 0:
			best, bestStart = index, start
		case start != nil && (bestStart == nil || start.Before(*bestStart)):
			best, bestStart = index, start
		}
	}

	if best < 0 {
		return nil
	}

	return maintenanceFrom(maintenances[best])
}

func maintenanceActive(maintenance statuspageMaintenance, now time.Time) bool {
	switch strings.ToLower(strings.TrimSpace(maintenance.Status)) {
	case "completed":
		return false
	case "in_progress", "verifying":
		return true
	}

	start := incidentStart(maintenance.ScheduledFor)
	end := incidentStart(maintenance.ScheduledUntil)

	if start == nil || end == nil {
		return false
	}

	return !now.Before(*start) && now.Before(*end)
}

func maintenanceFrom(maintenance statuspageMaintenance) *state.Incident {
	impact := strings.ToLower(strings.TrimSpace(maintenance.Impact))
	if impact == "" {
		impact = "maintenance"
	}

	return &state.Incident{
		Kind:       "maintenance",
		Summary:    strings.TrimSpace(maintenance.Name),
		Impact:     impact,
		URL:        strings.TrimSpace(maintenance.Shortlink),
		StartedAt:  incidentStart(maintenance.ScheduledFor),
		EndsAt:     incidentStart(maintenance.ScheduledUntil),
		Components: incidentComponentNames(maintenance.Components),
		Updates:    incidentUpdatesFrom(maintenance.IncidentUpdates),
	}
}

const maxUpcomingMaintenance = 3

// upcomingMaintenance returns the next scheduled windows, soonest first.
func upcomingMaintenance(items []statuspageMaintenance, now time.Time) []state.Maintenance {
	type candidate struct {
		window state.Maintenance
		start  time.Time
	}

	candidates := make([]candidate, 0, len(items))

	for _, item := range items {
		if strings.EqualFold(strings.TrimSpace(item.Status), "completed") {
			continue
		}

		start := incidentStart(item.ScheduledFor)
		if start == nil || !start.After(now) {
			continue
		}

		candidates = append(candidates, candidate{
			window: state.Maintenance{
				Summary:    strings.TrimSpace(item.Name),
				URL:        strings.TrimSpace(item.Shortlink),
				StartsAt:   start,
				EndsAt:     incidentStart(item.ScheduledUntil),
				Components: incidentComponentNames(item.Components),
			},
			start: *start,
		})
	}

	if len(candidates) == 0 {
		return nil
	}

	sort.SliceStable(candidates, func(i, j int) bool {
		return candidates[i].start.Before(candidates[j].start)
	})

	if len(candidates) > maxUpcomingMaintenance {
		candidates = candidates[:maxUpcomingMaintenance]
	}

	windows := make([]state.Maintenance, len(candidates))
	for index, item := range candidates {
		windows[index] = item.window
	}

	return windows
}

const maxIncidentUpdates = 5

// incidentUpdatesFrom keeps the most recent official updates, newest first.
func incidentUpdatesFrom(updates []statuspageUpdate) []state.IncidentUpdate {
	parsed := make([]state.IncidentUpdate, 0, len(updates))

	for _, update := range updates {
		body := strings.TrimSpace(update.Body)
		status := strings.ToLower(strings.TrimSpace(update.Status))

		if body == "" && status == "" {
			continue
		}

		parsed = append(parsed, state.IncidentUpdate{
			Status: status,
			Body:   body,
			At:     incidentStart(update.CreatedAt),
		})
	}

	sort.SliceStable(parsed, func(i, j int) bool {
		left, right := parsed[i].At, parsed[j].At

		switch {
		case left == nil:
			return false
		case right == nil:
			return true
		default:
			return left.After(*right)
		}
	})

	if len(parsed) > maxIncidentUpdates {
		parsed = parsed[:maxIncidentUpdates]
	}

	if len(parsed) == 0 {
		return nil
	}

	return parsed
}

func incidentStart(raw string) *time.Time {
	started, err := time.Parse(time.RFC3339, strings.TrimSpace(raw))
	if err != nil {
		return nil
	}

	return &started
}

func incidentComponentNames(components []statuspageComponent) []string {
	seen := make(map[string]struct{}, len(components))

	var names []string

	for _, component := range components {
		name := strings.TrimSpace(component.Name)
		if name == "" {
			continue
		}

		if _, ok := seen[name]; ok {
			continue
		}

		seen[name] = struct{}{}

		names = append(names, name)
	}

	return names
}

func earlier(incident, other statuspageIncident) bool {
	start, otherStart := incidentStart(incident.StartedAt), incidentStart(other.StartedAt)

	switch {
	case start == nil:
		return false
	case otherStart == nil:
		return true
	default:
		return start.Before(*otherStart)
	}
}

func isResolved(incident statuspageIncident) bool {
	switch strings.ToLower(strings.TrimSpace(incident.Status)) {
	case "resolved", "postmortem":
		return true
	default:
		return false
	}
}

func impactRank(impact string) int {
	switch strings.ToLower(strings.TrimSpace(impact)) {
	case "critical":
		return 3
	case "major":
		return 2
	case "minor":
		return 1
	default:
		return 0
	}
}

func componentStatus(raw string) (state.Status, error) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "operational":
		return state.StatusOperational, nil
	case "degraded_performance", "partial_outage", "under_maintenance":
		return state.StatusDegraded, nil
	case "major_outage":
		return state.StatusMajor, nil
	case "":
		return state.StatusUnknown, errors.New("component has no status")
	default:
		return state.StatusUnknown, fmt.Errorf("unknown component status %q", raw)
	}
}
