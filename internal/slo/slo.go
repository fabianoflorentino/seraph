// Package slo reports service level indicators for the published snapshot.
//
// It measures the reliability of the status board itself: how fresh the
// snapshot is and how many sources were collected successfully. It does not
// measure the health of the monitored vendors.
package slo

import (
	"sort"
	"time"

	"github.com/fabianoflorentino/seraph/internal/state"
)

const (
	// FreshnessTarget is the maximum acceptable snapshot age.
	FreshnessTarget = 30 * time.Minute
	// FreshnessAttainmentTarget is the minimum share of time within FreshnessTarget.
	FreshnessAttainmentTarget = 99.0
	// CollectionTarget is the minimum acceptable share of successful sources.
	CollectionTarget = 98.0
	// AvailabilityTarget is the reference 24-hour uptime for monitored services.
	AvailabilityTarget = 99.5
	// AvailabilityWindow is the history window used for the uptime summary.
	AvailabilityWindow = 24 * time.Hour
	// MinAvailabilityPoints is the minimum history needed for an uptime figure.
	MinAvailabilityPoints = 3
	// HistoryDays is the rolling window kept in the snapshot.
	HistoryDays = 30
	// HistoryWindow is the time span that HistoryDays covers.
	HistoryWindow = HistoryDays * 24 * time.Hour
	// MinHistoryDays is the minimum data days before attainment is declared.
	MinHistoryDays = 7
)

// Freshness reports how old the snapshot is against its target.
type Freshness struct {
	TargetSeconds int64 `json:"target_seconds"`
	Pass          bool  `json:"pass"`
}

// Collection reports how many catalog sources were collected successfully.
type Collection struct {
	OK            int     `json:"ok"`
	Failed        int     `json:"failed"`
	Percent       float64 `json:"percent"`
	TargetPercent float64 `json:"target_percent"`
	Pass          bool    `json:"pass"`
}

// StatusCounts summarizes the current state of the monitored services.
type StatusCounts struct {
	Operational int `json:"operational"`
	Degraded    int `json:"degraded"`
	Major       int `json:"major"`
	Unknown     int `json:"unknown"`
}

// Availability summarizes the 24-hour uptime of services with enough history.
// It is informational: it describes the monitored services, not the board.
type Availability struct {
	WindowHours    int     `json:"window_hours"`
	Services       int     `json:"services"`
	AveragePercent float64 `json:"average_percent"`
	MinPercent     float64 `json:"min_percent"`
	TargetPercent  float64 `json:"target_percent"`
	BelowTarget    int     `json:"below_target"`
}

// HistoryDay is one day of the rolling SLO attainment series.
type HistoryDay struct {
	Date              string  `json:"date"`
	FreshnessPercent  float64 `json:"freshness_percent"`
	CollectionPercent float64 `json:"collection_percent"`
	FreshnessSeconds  int64   `json:"freshness_seconds"`
	SourcesOK         int     `json:"sources_ok"`
	SourcesFailed     int     `json:"sources_failed"`
	Runs              int     `json:"runs"`
}

// History summarizes the rolling SLO attainment kept in the snapshot.
type History struct {
	WindowDays              int          `json:"window_days"`
	DataDays                int          `json:"data_days"`
	MinDays                 int          `json:"min_days"`
	FreshnessPercent        float64      `json:"freshness_percent"`
	FreshnessTargetPercent  float64      `json:"freshness_target_percent"`
	CollectionPercent       float64      `json:"collection_percent"`
	CollectionTargetPercent float64      `json:"collection_target_percent"`
	EnoughData              bool         `json:"enough_data"`
	FreshnessMet            bool         `json:"freshness_met"`
	CollectionMet           bool         `json:"collection_met"`
	Met                     bool         `json:"met"`
	FirstDay                string       `json:"first_day,omitempty"`
	LastDay                 string       `json:"last_day,omitempty"`
	Series                  []HistoryDay `json:"series,omitempty"`
}

// Report is the result of evaluating one snapshot.
type Report struct {
	GeneratedAt  time.Time    `json:"generated_at"`
	AgeSeconds   int64        `json:"age_seconds"`
	Freshness    Freshness    `json:"freshness"`
	Collection   Collection   `json:"collection"`
	Status       StatusCounts `json:"status"`
	Availability Availability `json:"availability"`
	History      History      `json:"history"`
}

// Build evaluates snap against now.
func Build(snap state.Snapshot, now time.Time) Report {
	age := now.Sub(snap.GeneratedAt)
	if age < 0 {
		age = 0
	}

	total := snap.Sources.OK + snap.Sources.Failed

	collectionPercent := 0.0
	if total > 0 {
		collectionPercent = float64(snap.Sources.OK) / float64(total) * 100
	}

	report := Report{
		GeneratedAt: snap.GeneratedAt,
		AgeSeconds:  int64(age / time.Second),
		Freshness: Freshness{
			TargetSeconds: int64(FreshnessTarget / time.Second),
			Pass:          age <= FreshnessTarget,
		},
		Collection: Collection{
			OK:            snap.Sources.OK,
			Failed:        snap.Sources.Failed,
			Percent:       collectionPercent,
			TargetPercent: CollectionTarget,
			Pass:          total > 0 && collectionPercent >= CollectionTarget,
		},
		Availability: Availability{
			WindowHours:   int(AvailabilityWindow / time.Hour),
			TargetPercent: AvailabilityTarget,
		},
	}

	for _, service := range snap.Services {
		switch service.Status {
		case state.StatusOperational:
			report.Status.Operational++
		case state.StatusDegraded:
			report.Status.Degraded++
		case state.StatusMajor:
			report.Status.Major++
		default:
			report.Status.Unknown++
		}
	}

	sum := 0.0
	minPercent := 0.0

	for _, service := range snap.Services {
		points, operational := historyWindow(service.Points, snap.GeneratedAt)

		if points < MinAvailabilityPoints {
			continue
		}

		percent := float64(operational) / float64(points) * 100

		report.Availability.Services++
		sum += percent

		if report.Availability.Services == 1 || percent < minPercent {
			minPercent = percent
		}

		if percent < AvailabilityTarget {
			report.Availability.BelowTarget++
		}
	}

	if report.Availability.Services > 0 {
		report.Availability.AveragePercent = sum / float64(report.Availability.Services)
		report.Availability.MinPercent = minPercent
	}

	report.History = buildHistory(snap.SLOHistory, now)

	return report
}

// UpdateHistory merges one collection run into the daily SLO history.
//
// Freshness is time-weighted: the site serves the previous snapshot from
// previousGeneratedAt until now, so the first FreshnessTarget of that gap is
// within target and the remainder is stale. The gap is split across UTC days.
// Collection is source-weighted and recorded on the current UTC day.
func UpdateHistory(
	previous []state.SLODay,
	previousGeneratedAt, now time.Time,
	sources state.Sources,
) []state.SLODay {
	buckets := make(map[string]*state.SLODay, len(previous)+1)

	for _, day := range previous {
		if day.Date == "" {
			continue
		}

		copied := day
		buckets[day.Date] = &copied
	}

	if !previousGeneratedAt.IsZero() && now.After(previousGeneratedAt) {
		start := previousGeneratedAt
		if windowStart := now.Add(-HistoryWindow); start.Before(windowStart) {
			start = windowStart
		}

		passEnd := previousGeneratedAt.Add(FreshnessTarget)
		if passEnd.After(now) {
			passEnd = now
		}

		if passEnd.After(start) {
			addInterval(buckets, start, passEnd, true)
		}

		failStart := passEnd
		if failStart.Before(start) {
			failStart = start
		}

		if now.After(failStart) {
			addInterval(buckets, failStart, now, false)
		}
	}

	today := now.UTC().Format("2006-01-02")
	todayBucket := bucket(buckets, today)
	todayBucket.SourcesOK += sources.OK
	todayBucket.SourcesFailed += sources.Failed
	todayBucket.Runs++

	cutoff := now.UTC().AddDate(0, 0, -(HistoryDays - 1)).Format("2006-01-02")
	days := make([]state.SLODay, 0, len(buckets))

	for _, day := range buckets {
		if day.Date < cutoff || day.Date > today {
			continue
		}

		days = append(days, *day)
	}

	sort.Slice(days, func(i, j int) bool {
		return days[i].Date < days[j].Date
	})

	return days
}

func buildHistory(days []state.SLODay, now time.Time) History {
	history := History{
		WindowDays:              HistoryDays,
		MinDays:                 MinHistoryDays,
		FreshnessTargetPercent:  FreshnessAttainmentTarget,
		CollectionTargetPercent: CollectionTarget,
	}

	cutoff := now.UTC().AddDate(0, 0, -(HistoryDays - 1)).Format("2006-01-02")
	today := now.UTC().Format("2006-01-02")

	var freshSeconds, freshPass int64

	var sourcesOK, sourcesFailed int

	series := make([]HistoryDay, 0, len(days))

	for _, day := range days {
		if day.Date < cutoff || day.Date > today {
			continue
		}

		if history.FirstDay == "" {
			history.FirstDay = day.Date
		}

		history.LastDay = day.Date

		if day.SourcesOK+day.SourcesFailed > 0 {
			history.DataDays++
		}

		freshSeconds += day.FreshnessSeconds
		freshPass += day.FreshnessPassSeconds
		sourcesOK += day.SourcesOK
		sourcesFailed += day.SourcesFailed

		if day.FreshnessSeconds > 0 || day.SourcesOK+day.SourcesFailed > 0 {
			series = append(series, HistoryDay{
				Date:              day.Date,
				FreshnessPercent:  percent(day.FreshnessPassSeconds, day.FreshnessSeconds),
				CollectionPercent: percent(int64(day.SourcesOK), int64(day.SourcesOK+day.SourcesFailed)),
				FreshnessSeconds:  day.FreshnessSeconds,
				SourcesOK:         day.SourcesOK,
				SourcesFailed:     day.SourcesFailed,
				Runs:              day.Runs,
			})
		}
	}

	history.FreshnessPercent = percent(freshPass, freshSeconds)
	history.CollectionPercent = percent(int64(sourcesOK), int64(sourcesOK+sourcesFailed))
	history.EnoughData = history.DataDays >= MinHistoryDays
	history.FreshnessMet = history.EnoughData && history.FreshnessPercent >= FreshnessAttainmentTarget
	history.CollectionMet = history.EnoughData && history.CollectionPercent >= CollectionTarget
	history.Met = history.FreshnessMet && history.CollectionMet
	history.Series = series

	return history
}

func addInterval(buckets map[string]*state.SLODay, start, end time.Time, pass bool) {
	for start.Before(end) {
		day := start.UTC().Format("2006-01-02")
		midnight := time.Date(
			start.UTC().Year(), start.UTC().Month(), start.UTC().Day(),
			0, 0, 0, 0, time.UTC,
		).AddDate(0, 0, 1)

		chunkEnd := end
		if midnight.Before(chunkEnd) {
			chunkEnd = midnight
		}

		if seconds := int64(chunkEnd.Sub(start) / time.Second); seconds > 0 {
			entry := bucket(buckets, day)
			entry.FreshnessSeconds += seconds

			if pass {
				entry.FreshnessPassSeconds += seconds
			}
		}

		start = chunkEnd
	}
}

func bucket(buckets map[string]*state.SLODay, day string) *state.SLODay {
	entry, ok := buckets[day]
	if !ok {
		entry = &state.SLODay{Date: day}
		buckets[day] = entry
	}

	return entry
}

func percent(part, total int64) float64 {
	if total <= 0 {
		return 0
	}

	return float64(part) / float64(total) * 100
}

// historyWindow counts the points inside the 24-hour window ending at the
// snapshot time and how many of them were operational. The one-minute grace
// matches the dashboard so small clock skew does not drop recent points.
func historyWindow(points []state.Point, generatedAt time.Time) (int, int) {
	start := generatedAt.Add(-AvailabilityWindow)
	end := generatedAt.Add(time.Minute)

	total, operational := 0, 0

	for _, point := range points {
		if point.At.Before(start) || point.At.After(end) {
			continue
		}

		total++

		if point.Status == state.StatusOperational {
			operational++
		}
	}

	return total, operational
}
