package cmd

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"time"

	"github.com/spf13/cobra"

	"github.com/fabianoflorentino/seraph/internal/catalog"
	"github.com/fabianoflorentino/seraph/internal/collector"
	"github.com/fabianoflorentino/seraph/internal/slo"
	"github.com/fabianoflorentino/seraph/internal/state"
)

const defaultCatalogDir = "catalog/packs"

func newSyncCommand(opts *rootOptions) *cobra.Command {
	var catalogDir string

	cmd := &cobra.Command{
		Use:   "sync",
		Short: "Collect catalog services and write the dashboard snapshot",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			cfg, err := loadConfig(opts)
			if err != nil {
				return err
			}

			logger, err := newLogger(cfg.LogLevel, cmd.ErrOrStderr())
			if err != nil {
				return err
			}

			cat, err := catalog.Load(os.DirFS(catalogDir), ".")
			if err != nil {
				return err
			}

			observer := collector.New(
				opts.httpClient,
				collector.WithConcurrency(cfg.Concurrency),
				collector.WithRetries(cfg.Retries),
				collector.WithTimeout(cfg.Timeout.Duration()),
			)

			services := observer.Collect(cmd.Context(), cat.Services)

			var sources state.Sources

			for _, service := range services {
				if service.Error != "" {
					sources.Failed++
					logger.Warn("service collection failed", "service", service.Slug, "error", service.Error)

					continue
				}

				sources.OK++
			}

			outPath := filepath.Join(cfg.OutDir, "state.json")
			now := time.Now()
			snapshot := state.NewSnapshot(now, services)
			snapshot.Sources = sources

			previous, readErr := state.Read(outPath)
			if readErr == nil {
				snapshot.Services = state.MergeHistory(previous, snapshot.Services, state.DefaultHistoryLimit)
				snapshot.SLOHistory = slo.UpdateHistory(
					previous.SLOHistory, previous.GeneratedAt, now, sources,
				)
			} else {
				if !errors.Is(readErr, fs.ErrNotExist) {
					logger.Warn("could not read previous snapshot", "error", readErr)
				}

				snapshot.SLOHistory = slo.UpdateHistory(nil, time.Time{}, now, sources)
			}

			if err := state.WriteAtomic(outPath, snapshot); err != nil {
				return err
			}

			logger.Info(
				"snapshot written",
				"path", outPath,
				"services", len(services),
				"ok", sources.OK,
				"failed", sources.Failed,
			)

			_, err = fmt.Fprintf(cmd.OutOrStdout(), "wrote %s with %d services\n", outPath, len(services))

			return err
		},
	}

	cmd.Flags().StringVar(&catalogDir, "catalog", defaultCatalogDir, "directory containing catalog packs")

	return cmd
}
