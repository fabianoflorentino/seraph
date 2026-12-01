package cmd

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/fabianoflorentino/seraph/internal/slo"
	"github.com/fabianoflorentino/seraph/internal/state"
)

func TestSLOCommandText(t *testing.T) {
	t.Parallel()

	statePath, configPath := writeSLOSnapshot(t)

	var stdout bytes.Buffer

	root := newRootCommand(&rootOptions{})
	root.SetOut(&stdout)
	root.SetErr(io.Discard)
	root.SetArgs([]string{"--config", configPath, "slo", "--state", statePath})

	if err := root.Execute(); err != nil {
		t.Fatalf("Execute: %v", err)
	}

	out := stdout.String()

	for _, want := range []string{
		"SLO REPORT",
		"freshness",
		"PASS",
		"2/2 sources (100.0%",
		"1 total (operational 1, degraded 0, major 0, unknown 0)",
		"services 24h",
		"100.00% avg",
		"freshness 30d",
		"collection 30d",
		"8 days",
	} {
		if !strings.Contains(out, want) {
			t.Fatalf("output = %q, want %q", out, want)
		}
	}
}

func TestSLOCommandJSON(t *testing.T) {
	t.Parallel()

	statePath, configPath := writeSLOSnapshot(t)

	var stdout bytes.Buffer

	root := newRootCommand(&rootOptions{})
	root.SetOut(&stdout)
	root.SetErr(io.Discard)
	root.SetArgs([]string{"--config", configPath, "slo", "--state", statePath, "--json"})

	if err := root.Execute(); err != nil {
		t.Fatalf("Execute: %v", err)
	}

	var report slo.Report
	if err := json.Unmarshal(stdout.Bytes(), &report); err != nil {
		t.Fatalf("decode output: %v", err)
	}

	if !report.Freshness.Pass || !report.Collection.Pass {
		t.Fatalf("report = %+v, want passing freshness and collection", report)
	}

	if report.Collection.OK != 2 || report.Availability.Services != 1 {
		t.Fatalf("report = %+v, want two sources and one availability sample", report)
	}

	if report.Status.Operational != 1 {
		t.Fatalf("status = %+v, want one operational service", report.Status)
	}

	if !report.History.Met || report.History.DataDays != 8 {
		t.Fatalf("history = %+v, want met with eight data days", report.History)
	}

	if !report.History.FreshnessMet || !report.History.CollectionMet {
		t.Fatalf("history = %+v, want both objectives met", report.History)
	}
}

func TestSLOCommandDefaultsToOutDir(t *testing.T) {
	t.Parallel()

	outDir := t.TempDir()
	writeSLOState(t, filepath.Join(outDir, "state.json"))

	configPath := filepath.Join(t.TempDir(), "seraph.yml")
	if err := os.WriteFile(configPath, []byte(fmt.Sprintf("out_dir: %q\nlog_level: error\n", outDir)), 0o600); err != nil {
		t.Fatalf("write config: %v", err)
	}

	var stdout bytes.Buffer

	root := newRootCommand(&rootOptions{})
	root.SetOut(&stdout)
	root.SetErr(io.Discard)
	root.SetArgs([]string{"--config", configPath, "slo"})

	if err := root.Execute(); err != nil {
		t.Fatalf("Execute: %v", err)
	}

	if !strings.Contains(stdout.String(), filepath.Join(outDir, "state.json")) {
		t.Fatalf("output = %q, want default snapshot path", stdout.String())
	}
}

func TestSLOCommandMissingSnapshot(t *testing.T) {
	t.Parallel()

	configPath := filepath.Join(t.TempDir(), "seraph.yml")
	if err := os.WriteFile(configPath, []byte("out_dir: "+filepath.Join(t.TempDir(), "out")+"\nlog_level: error\n"), 0o600); err != nil {
		t.Fatalf("write config: %v", err)
	}

	root := newRootCommand(&rootOptions{})
	root.SetOut(io.Discard)
	root.SetErr(io.Discard)
	root.SetArgs([]string{
		"--config", configPath,
		"slo", "--state", filepath.Join(t.TempDir(), "missing.json"),
	})

	if err := root.Execute(); err == nil {
		t.Fatal("Execute: want an error for a missing snapshot")
	}
}

func writeSLOSnapshot(t *testing.T) (string, string) {
	t.Helper()

	statePath := filepath.Join(t.TempDir(), "state.json")
	writeSLOState(t, statePath)

	configPath := filepath.Join(t.TempDir(), "seraph.yml")
	if err := os.WriteFile(configPath, []byte("out_dir: "+t.TempDir()+"\nlog_level: error\n"), 0o600); err != nil {
		t.Fatalf("write config: %v", err)
	}

	return statePath, configPath
}

func TestSLOCommandCollecting(t *testing.T) {
	t.Parallel()

	statePath := filepath.Join(t.TempDir(), "state.json")
	writeSLOStateWithDays(t, statePath, 5)

	configPath := filepath.Join(t.TempDir(), "seraph.yml")
	if err := os.WriteFile(configPath, []byte("out_dir: "+t.TempDir()+"\nlog_level: error\n"), 0o600); err != nil {
		t.Fatalf("write config: %v", err)
	}

	var stdout bytes.Buffer

	root := newRootCommand(&rootOptions{})
	root.SetOut(&stdout)
	root.SetErr(io.Discard)
	root.SetArgs([]string{"--config", configPath, "slo", "--state", statePath})

	if err := root.Execute(); err != nil {
		t.Fatalf("Execute: %v", err)
	}

	out := stdout.String()
	if !strings.Contains(out, "COLLECTING") || !strings.Contains(out, "5/7 days") {
		t.Fatalf("output = %q, want the collecting history state", out)
	}
}

func TestSLOCommandWithoutHistory(t *testing.T) {
	t.Parallel()

	statePath := filepath.Join(t.TempDir(), "state.json")
	snap := state.Snapshot{
		SchemaVersion: state.SchemaVersion,
		GeneratedAt:   time.Now().UTC().Add(-5 * time.Minute),
		Sources:       state.Sources{OK: 1},
	}

	if err := state.WriteAtomic(statePath, snap); err != nil {
		t.Fatalf("write snapshot: %v", err)
	}

	configPath := filepath.Join(t.TempDir(), "seraph.yml")
	if err := os.WriteFile(configPath, []byte("out_dir: "+t.TempDir()+"\nlog_level: error\n"), 0o600); err != nil {
		t.Fatalf("write config: %v", err)
	}

	var stdout bytes.Buffer

	root := newRootCommand(&rootOptions{})
	root.SetOut(&stdout)
	root.SetErr(io.Discard)
	root.SetArgs([]string{"--config", configPath, "slo", "--state", statePath})

	if err := root.Execute(); err != nil {
		t.Fatalf("Execute: %v", err)
	}

	if !strings.Contains(stdout.String(), "no data yet") {
		t.Fatalf("output = %q, want the no-history message", stdout.String())
	}
}

func writeSLOState(t *testing.T, statePath string) {
	t.Helper()

	writeSLOStateWithDays(t, statePath, 8)
}

func writeSLOStateWithDays(t *testing.T, statePath string, historyDaysCount int) {
	t.Helper()

	generated := time.Now().UTC().Add(-5 * time.Minute)

	snap := state.Snapshot{
		SchemaVersion: state.SchemaVersion,
		GeneratedAt:   generated,
		Sources:       state.Sources{OK: 2},
		SLOHistory:    sloHistoryDays(generated, historyDaysCount),
		Services: []state.Service{
			{
				Slug:   "example",
				Name:   "Example",
				Status: state.StatusOperational,
				Points: []state.Point{
					{At: generated.Add(-1 * time.Hour), Status: state.StatusOperational},
					{At: generated.Add(-2 * time.Hour), Status: state.StatusOperational},
					{At: generated.Add(-3 * time.Hour), Status: state.StatusOperational},
				},
			},
		},
	}

	if err := state.WriteAtomic(statePath, snap); err != nil {
		t.Fatalf("write snapshot: %v", err)
	}
}

func sloHistoryDays(generated time.Time, count int) []state.SLODay {
	days := make([]state.SLODay, 0, count)

	for offset := count - 1; offset >= 0; offset-- {
		days = append(days, state.SLODay{
			Date:                 generated.UTC().AddDate(0, 0, -offset).Format("2006-01-02"),
			FreshnessSeconds:     86400,
			FreshnessPassSeconds: 86400,
			SourcesOK:            2,
			Runs:                 1,
		})
	}

	return days
}
