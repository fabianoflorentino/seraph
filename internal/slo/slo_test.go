package slo

import (
	"math"
	"testing"
	"time"

	"github.com/fabianoflorentino/seraph/internal/state"
)

func TestBuild(t *testing.T) {
	t.Parallel()

	now := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)

	tests := []struct {
		name  string
		snap  state.Snapshot
		now   time.Time
		check func(t *testing.T, report Report)
	}{
		{
			name: "healthy snapshot meets freshness and collection",
			snap: state.Snapshot{
				GeneratedAt: now.Add(-5 * time.Minute),
				Sources:     state.Sources{OK: 3},
				Services: []state.Service{
					{Slug: "a", Status: state.StatusOperational, Points: []state.Point{
						{At: now.Add(-1 * time.Hour), Status: state.StatusOperational},
						{At: now.Add(-2 * time.Hour), Status: state.StatusOperational},
						{At: now.Add(-3 * time.Hour), Status: state.StatusOperational},
					}},
					{Slug: "b", Status: state.StatusOperational, Points: []state.Point{
						{At: now.Add(-1 * time.Hour), Status: state.StatusOperational},
						{At: now.Add(-2 * time.Hour), Status: state.StatusOperational},
						{At: now.Add(-3 * time.Hour), Status: state.StatusOperational},
					}},
				},
			},
			now: now,
			check: func(t *testing.T, report Report) {
				t.Helper()

				if report.AgeSeconds != 300 {
					t.Fatalf("AgeSeconds = %d, want 300", report.AgeSeconds)
				}

				if !report.Freshness.Pass || report.Freshness.TargetSeconds != 1800 {
					t.Fatalf("Freshness = %+v, want pass with 1800s target", report.Freshness)
				}

				if !report.Collection.Pass || report.Collection.OK != 3 || report.Collection.Failed != 0 {
					t.Fatalf("Collection = %+v, want 3/3 passing", report.Collection)
				}

				near(t, report.Collection.Percent, 100)

				if report.Status.Operational != 2 {
					t.Fatalf("Status = %+v, want two operational", report.Status)
				}

				if report.Availability.Services != 2 {
					t.Fatalf("Availability.Services = %d, want 2", report.Availability.Services)
				}

				near(t, report.Availability.AveragePercent, 100)
				near(t, report.Availability.MinPercent, 100)

				if report.Availability.BelowTarget != 0 || report.Availability.TargetPercent != AvailabilityTarget {
					t.Fatalf("Availability = %+v, want no services below target", report.Availability)
				}
			},
		},
		{
			name: "stale snapshot with failing collection",
			snap: state.Snapshot{
				GeneratedAt: now.Add(-2 * time.Hour),
				Sources:     state.Sources{OK: 90, Failed: 10},
				Services: []state.Service{
					{Slug: "a", Status: state.StatusDegraded, Points: []state.Point{
						{At: now.Add(-3 * time.Hour), Status: state.StatusOperational},
						{At: now.Add(-4 * time.Hour), Status: state.StatusOperational},
						{At: now.Add(-5 * time.Hour), Status: state.StatusDegraded},
					}},
				},
			},
			now: now,
			check: func(t *testing.T, report Report) {
				t.Helper()

				if report.Freshness.Pass || report.AgeSeconds != 7200 {
					t.Fatalf("Freshness = %+v, want stale failure", report.Freshness)
				}

				if report.Collection.Pass || report.Collection.Percent != 90 {
					t.Fatalf("Collection = %+v, want 90%% failure", report.Collection)
				}

				if report.Status.Degraded != 1 {
					t.Fatalf("Status = %+v, want one degraded", report.Status)
				}

				if report.Availability.Services != 1 || report.Availability.BelowTarget != 1 {
					t.Fatalf("Availability = %+v, want one sample below target", report.Availability)
				}

				near(t, report.Availability.AveragePercent, 200.0/3.0)
				near(t, report.Availability.MinPercent, 200.0/3.0)
			},
		},
		{
			name: "empty snapshot fails collection",
			snap: state.Snapshot{
				GeneratedAt: now,
			},
			now: now,
			check: func(t *testing.T, report Report) {
				t.Helper()

				if report.AgeSeconds != 0 || !report.Freshness.Pass {
					t.Fatalf("Freshness = %+v / age %d, want fresh", report.Freshness, report.AgeSeconds)
				}

				if report.Collection.Pass || report.Collection.Percent != 0 {
					t.Fatalf("Collection = %+v, want failure with no sources", report.Collection)
				}

				if report.Status != (StatusCounts{}) {
					t.Fatalf("Status = %+v, want zero counts", report.Status)
				}

				if report.Availability.Services != 0 || report.Availability.AveragePercent != 0 {
					t.Fatalf("Availability = %+v, want no samples", report.Availability)
				}
			},
		},
		{
			name: "future timestamp clamps age to zero",
			snap: state.Snapshot{
				GeneratedAt: now.Add(10 * time.Minute),
				Sources:     state.Sources{OK: 1},
			},
			now: now,
			check: func(t *testing.T, report Report) {
				t.Helper()

				if report.AgeSeconds != 0 || !report.Freshness.Pass {
					t.Fatalf("Freshness = %+v / age %d, want clamped pass", report.Freshness, report.AgeSeconds)
				}
			},
		},
		{
			name: "availability window and minimum points",
			snap: state.Snapshot{
				GeneratedAt: now,
				Sources:     state.Sources{OK: 6},
				Services: []state.Service{
					{Slug: "short", Status: state.StatusOperational, Points: []state.Point{
						{At: now.Add(-1 * time.Hour), Status: state.StatusOperational},
						{At: now.Add(-2 * time.Hour), Status: state.StatusOperational},
					}},
					{Slug: "boundary", Status: state.StatusOperational, Points: []state.Point{
						{At: now.Add(-AvailabilityWindow), Status: state.StatusOperational},
						{At: now.Add(-1 * time.Hour), Status: state.StatusOperational},
						{At: now.Add(-2 * time.Hour), Status: state.StatusOperational},
					}},
					{Slug: "old", Status: state.StatusOperational, Points: []state.Point{
						{At: now.Add(-AvailabilityWindow - time.Second), Status: state.StatusOperational},
						{At: now.Add(-1 * time.Hour), Status: state.StatusOperational},
						{At: now.Add(-2 * time.Hour), Status: state.StatusOperational},
					}},
					{Slug: "future", Status: state.StatusOperational, Points: []state.Point{
						{At: now.Add(2 * time.Minute), Status: state.StatusOperational},
						{At: now.Add(-1 * time.Hour), Status: state.StatusOperational},
						{At: now.Add(-2 * time.Hour), Status: state.StatusOperational},
						{At: now.Add(-3 * time.Hour), Status: state.StatusOperational},
					}},
					{Slug: "mixed", Status: state.StatusDegraded, Points: []state.Point{
						{At: now.Add(-1 * time.Hour), Status: state.StatusOperational},
						{At: now.Add(-2 * time.Hour), Status: state.StatusDegraded},
						{At: now.Add(-3 * time.Hour), Status: state.StatusMajor},
					}},
					{Slug: "unknown", Status: state.StatusUnknown},
				},
			},
			now: now,
			check: func(t *testing.T, report Report) {
				t.Helper()

				if report.Availability.Services != 3 {
					t.Fatalf("Availability.Services = %d, want 3", report.Availability.Services)
				}

				near(t, report.Availability.AveragePercent, 700.0/9.0)
				near(t, report.Availability.MinPercent, 100.0/3.0)

				if report.Availability.BelowTarget != 1 {
					t.Fatalf("Availability.BelowTarget = %d, want 1", report.Availability.BelowTarget)
				}

				want := StatusCounts{Operational: 4, Degraded: 1, Unknown: 1}
				if report.Status != want {
					t.Fatalf("Status = %+v, want %+v", report.Status, want)
				}
			},
		},
		{
			name: "values exactly at target pass",
			snap: state.Snapshot{
				GeneratedAt: now.Add(-FreshnessTarget),
				Sources:     state.Sources{OK: 98, Failed: 2},
			},
			now: now,
			check: func(t *testing.T, report Report) {
				t.Helper()

				if !report.Freshness.Pass {
					t.Fatalf("Freshness = %+v, want pass at the boundary", report.Freshness)
				}

				if !report.Collection.Pass {
					t.Fatalf("Collection = %+v, want pass at 98%%", report.Collection)
				}
			},
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()

			tt.check(t, Build(tt.snap, tt.now))
		})
	}
}

func near(t *testing.T, got, want float64) {
	t.Helper()

	if math.Abs(got-want) > 1e-6 {
		t.Fatalf("got %v, want %v", got, want)
	}
}

func TestUpdateHistory(t *testing.T) {
	t.Parallel()

	base := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)

	tests := []struct {
		name     string
		previous []state.SLODay
		prev     time.Time
		now      time.Time
		sources  state.Sources
		check    func(t *testing.T, days []state.SLODay)
	}{
		{
			name:    "first run records collection only",
			now:     base,
			sources: state.Sources{OK: 2, Failed: 1},
			check: func(t *testing.T, days []state.SLODay) {
				t.Helper()

				if len(days) != 1 {
					t.Fatalf("days = %+v, want one day", days)
				}

				checkDay(t, days, "2026-12-01", 0, 0, 2, 1, 1)
			},
		},
		{
			name:    "short gap is fully within target",
			prev:    base.Add(-10 * time.Minute),
			now:     base,
			sources: state.Sources{OK: 3},
			check: func(t *testing.T, days []state.SLODay) {
				t.Helper()

				checkDay(t, days, "2026-12-01", 600, 600, 3, 0, 1)
			},
		},
		{
			name:    "long gap splits pass and fail",
			prev:    base.Add(-2 * time.Hour),
			now:     base,
			sources: state.Sources{OK: 1},
			check: func(t *testing.T, days []state.SLODay) {
				t.Helper()

				checkDay(t, days, "2026-12-01", 7200, 1800, 1, 0, 1)
			},
		},
		{
			name:    "short gap across UTC midnight",
			prev:    time.Date(2026, 12, 1, 23, 50, 0, 0, time.UTC),
			now:     time.Date(2026, 12, 2, 0, 10, 0, 0, time.UTC),
			sources: state.Sources{OK: 2},
			check: func(t *testing.T, days []state.SLODay) {
				t.Helper()

				checkDay(t, days, "2026-12-01", 600, 600, 0, 0, 0)
				checkDay(t, days, "2026-12-02", 600, 600, 2, 0, 1)
			},
		},
		{
			name:    "long gap across UTC midnight",
			prev:    time.Date(2026, 12, 1, 23, 40, 0, 0, time.UTC),
			now:     time.Date(2026, 12, 2, 0, 20, 0, 0, time.UTC),
			sources: state.Sources{OK: 4},
			check: func(t *testing.T, days []state.SLODay) {
				t.Helper()

				checkDay(t, days, "2026-12-01", 1200, 1200, 0, 0, 0)
				checkDay(t, days, "2026-12-02", 1200, 600, 4, 0, 1)
			},
		},
		{
			name: "existing day is merged",
			previous: []state.SLODay{
				{Date: "2026-12-01", FreshnessSeconds: 60, FreshnessPassSeconds: 60, SourcesOK: 1, Runs: 1},
			},
			prev:    base.Add(-5 * time.Minute),
			now:     base,
			sources: state.Sources{OK: 2},
			check: func(t *testing.T, days []state.SLODay) {
				t.Helper()

				checkDay(t, days, "2026-12-01", 360, 360, 3, 0, 2)
			},
		},
		{
			name:    "future previous timestamp ignores freshness",
			prev:    base.Add(time.Hour),
			now:     base,
			sources: state.Sources{OK: 4},
			check: func(t *testing.T, days []state.SLODay) {
				t.Helper()

				checkDay(t, days, "2026-12-01", 0, 0, 4, 0, 1)
			},
		},
		{
			name:     "history is capped to the rolling window",
			previous: historyDays(base, 40, 86400, 1, 0),
			now:      base,
			sources:  state.Sources{OK: 1},
			check: func(t *testing.T, days []state.SLODay) {
				t.Helper()

				if len(days) != HistoryDays {
					t.Fatalf("len(days) = %d, want %d", len(days), HistoryDays)
				}

				checkDay(t, days, "2026-11-02", 86400, 86400, 1, 0, 1)
				checkDay(t, days, "2026-12-01", 86400, 86400, 2, 0, 2)
			},
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()

			tt.check(t, UpdateHistory(tt.previous, tt.prev, tt.now, tt.sources))
		})
	}
}

func TestBuildHistory(t *testing.T) {
	t.Parallel()

	now := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)

	tests := []struct {
		name  string
		days  []state.SLODay
		check func(t *testing.T, history History)
	}{
		{
			name: "seven perfect days meet both objectives",
			days: historyDays(now, 7, 86400, 10, 0),
			check: func(t *testing.T, history History) {
				t.Helper()

				if !history.EnoughData || !history.Met {
					t.Fatalf("history = %+v, want met after seven days", history)
				}

				if history.DataDays != 7 || len(history.Series) != 7 {
					t.Fatalf("history = %+v, want seven data days", history)
				}

				near(t, history.FreshnessPercent, 100)
				near(t, history.CollectionPercent, 100)
			},
		},
		{
			name: "six days are not enough",
			days: historyDays(now, 6, 86400, 10, 0),
			check: func(t *testing.T, history History) {
				t.Helper()

				if history.EnoughData || history.Met {
					t.Fatalf("history = %+v, want collecting after six days", history)
				}

				if history.DataDays != 6 {
					t.Fatalf("DataDays = %d, want 6", history.DataDays)
				}
			},
		},
		{
			name: "freshness below target fails the objective",
			days: historyDays(now, 7, 84672, 10, 0),
			check: func(t *testing.T, history History) {
				t.Helper()

				if !history.EnoughData || history.FreshnessMet {
					t.Fatalf("history = %+v, want freshness below target", history)
				}

				if !history.CollectionMet || history.Met {
					t.Fatalf("history = %+v, want collection met but overall unmet", history)
				}

				near(t, history.FreshnessPercent, 98)
			},
		},
		{
			name: "collection below target fails the objective",
			days: historyDays(now, 7, 86400, 97, 3),
			check: func(t *testing.T, history History) {
				t.Helper()

				if !history.EnoughData || history.CollectionMet || history.Met {
					t.Fatalf("history = %+v, want collection below target", history)
				}

				if !history.FreshnessMet {
					t.Fatalf("history = %+v, want freshness met", history)
				}

				near(t, history.CollectionPercent, 97)
			},
		},
		{
			name: "old days are excluded from the window",
			days: append(
				historyDays(now, 7, 86400, 10, 0),
				historyDays(now.AddDate(0, 0, -40), 1, 0, 10, 10)...,
			),
			check: func(t *testing.T, history History) {
				t.Helper()

				if history.DataDays != 7 || len(history.Series) != 7 {
					t.Fatalf("history = %+v, want only the seven recent days", history)
				}
			},
		},
		{
			name: "empty history stays collecting",
			check: func(t *testing.T, history History) {
				t.Helper()

				if history.DataDays != 0 || len(history.Series) != 0 || history.Met {
					t.Fatalf("history = %+v, want empty history", history)
				}
			},
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()

			snap := state.Snapshot{
				GeneratedAt: now.Add(-5 * time.Minute),
				Sources:     state.Sources{OK: 1},
				SLOHistory:  tt.days,
			}

			tt.check(t, Build(snap, now).History)
		})
	}
}

func historyDays(now time.Time, count int, freshPass int64, ok, failed int) []state.SLODay {
	days := make([]state.SLODay, 0, count)

	for offset := 0; offset < count; offset++ {
		days = append(days, state.SLODay{
			Date:                 now.UTC().AddDate(0, 0, -offset).Format("2006-01-02"),
			FreshnessSeconds:     86400,
			FreshnessPassSeconds: freshPass,
			SourcesOK:            ok,
			SourcesFailed:        failed,
			Runs:                 1,
		})
	}

	return days
}

func checkDay(t *testing.T, days []state.SLODay, date string, fresh, pass int64, ok, failed, runs int) {
	t.Helper()

	for _, day := range days {
		if day.Date != date {
			continue
		}

		if day.FreshnessSeconds != fresh ||
			day.FreshnessPassSeconds != pass ||
			day.SourcesOK != ok ||
			day.SourcesFailed != failed ||
			day.Runs != runs {
			t.Fatalf("day %s = %+v, want fresh=%d pass=%d ok=%d failed=%d runs=%d",
				date, day, fresh, pass, ok, failed, runs)
		}

		return
	}

	t.Fatalf("day %s not found in %+v", date, days)
}
