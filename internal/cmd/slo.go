package cmd

import (
	"encoding/json"
	"fmt"
	"io"
	"path/filepath"
	"text/tabwriter"
	"time"

	"github.com/spf13/cobra"

	"github.com/fabianoflorentino/seraph/internal/slo"
	"github.com/fabianoflorentino/seraph/internal/state"
)

func newSLOCommand(opts *rootOptions) *cobra.Command {
	var (
		statePath string
		asJSON    bool
	)

	cmd := &cobra.Command{
		Use:   "slo",
		Short: "Report freshness, collection health, and 24h availability",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			cfg, err := loadConfig(opts)
			if err != nil {
				return err
			}

			path := statePath
			if path == "" {
				path = filepath.Join(cfg.OutDir, "state.json")
			}

			snap, err := state.Read(path)
			if err != nil {
				return err
			}

			report := slo.Build(snap, time.Now())

			if asJSON {
				encoder := json.NewEncoder(cmd.OutOrStdout())
				encoder.SetIndent("", "  ")

				return encoder.Encode(report)
			}

			return writeSLOText(cmd.OutOrStdout(), path, report)
		},
	}

	flags := cmd.Flags()
	flags.StringVar(&statePath, "state", "", "snapshot path (default <out_dir>/state.json)")
	flags.BoolVar(&asJSON, "json", false, "emit machine-readable JSON")

	return cmd
}

func writeSLOText(w io.Writer, path string, report slo.Report) error {
	writer := tabwriter.NewWriter(w, 0, 0, 2, ' ', 0)
	total := report.Status.Operational + report.Status.Degraded + report.Status.Major + report.Status.Unknown

	_, _ = fmt.Fprintf(writer, "SLO REPORT\t%s\n", path)
	_, _ = fmt.Fprintf(writer, "generated_at\t%s\n", report.GeneratedAt.UTC().Format(time.RFC3339))
	_, _ = fmt.Fprintf(writer, "freshness\t%s (target <= %s)\t%s\n",
		formatAge(report.AgeSeconds), slo.FreshnessTarget, passLabel(report.Freshness.Pass))
	_, _ = fmt.Fprintf(writer, "collection\t%d/%d sources (%.1f%%, target >= %.1f%%)\t%s\n",
		report.Collection.OK, report.Collection.OK+report.Collection.Failed, report.Collection.Percent,
		report.Collection.TargetPercent, passLabel(report.Collection.Pass))
	_, _ = fmt.Fprintf(writer, "services\t%d total (operational %d, degraded %d, major %d, unknown %d)\n",
		total, report.Status.Operational, report.Status.Degraded, report.Status.Major, report.Status.Unknown)

	if report.History.DataDays == 0 {
		_, _ = fmt.Fprintf(writer, "history 30d\tno data yet (starts on the next sync)\n")
	} else {
		_, _ = fmt.Fprintf(writer, "freshness 30d\t%.1f%% (target >= %.1f%%)\t%s\t%s\n",
			report.History.FreshnessPercent, report.History.FreshnessTargetPercent,
			historyLabel(report.History.FreshnessMet, report.History.EnoughData),
			historyDaysLabel(report.History))
		_, _ = fmt.Fprintf(writer, "collection 30d\t%.1f%% (target >= %.1f%%)\t%s\t%s\n",
			report.History.CollectionPercent, report.History.CollectionTargetPercent,
			historyLabel(report.History.CollectionMet, report.History.EnoughData),
			historyDaysLabel(report.History))
	}

	if report.Availability.Services == 0 {
		_, _ = fmt.Fprintf(writer, "services 24h\tno samples (need >= %d points per service; informational)\n",
			slo.MinAvailabilityPoints)
	} else {
		_, _ = fmt.Fprintf(writer, "services 24h\t%.2f%% avg, %.2f%% min (%d/%d below %.1f%%; informational)\n",
			report.Availability.AveragePercent, report.Availability.MinPercent,
			report.Availability.BelowTarget, report.Availability.Services, report.Availability.TargetPercent)
	}

	return writer.Flush()
}

func formatAge(seconds int64) string {
	if seconds < 0 {
		seconds = 0
	}

	return (time.Duration(seconds) * time.Second).String()
}

func passLabel(pass bool) string {
	if pass {
		return "PASS"
	}

	return "FAIL"
}

func historyLabel(met, enough bool) string {
	if !enough {
		return "COLLECTING"
	}

	return passLabel(met)
}

func historyDaysLabel(history slo.History) string {
	if history.EnoughData {
		return fmt.Sprintf("%d days", history.DataDays)
	}

	return fmt.Sprintf("%d/%d days", history.DataDays, history.MinDays)
}
