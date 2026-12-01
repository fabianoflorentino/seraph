# Service Level Objectives

seraph is a static status board: a collector publishes `state.json` and GitHub
Pages serves it. Its service level objectives describe **how fresh and
available the board is**, not whether the monitored vendors are up.

There is no SLA. seraph has no contractual consumers or credits; the targets
below are internal service targets used to practice SRE discipline.

## Service level indicators

| SLI | Definition | Source |
| --- | --- | --- |
| Freshness | `now - generated_at` when the snapshot is read. | `state.json` |
| Collection | `sources.ok / (sources.ok + sources.failed)` for a published snapshot. | `state.json` |
| Availability | Successful probes divided by probes. A probe succeeds when `/data/state.json` returns HTTP 200 with valid JSON, `schema_version` 1, and age `<= 60 min`. | External monitor |
| Schema validity | Published snapshots that pass validation divided by published snapshots. | `seraph sync` |
| Deploy | Dashboard workflow success rate and p95 time from commit to Pages. | GitHub Actions |

Availability cannot be derived from the snapshot: a site that is down cannot
serve it. Use an external monitor (UptimeRobot, Cloudflare Health Checks, or
similar) every 1-5 minutes against `/data/state.json`.

## Objectives (30-day rolling window)

| SLO | Target | Notes |
| --- | --- | --- |
| Freshness | 99% of the time age `<= 30 min` | p95 age `<= 20 min`; the Cloudflare cron runs every 5 minutes and a collection takes a couple of minutes. |
| Collection | `>= 98%` of sources per day | Fail-soft: one broken source yields `unknown` and never aborts the run. |
| Availability | `>= 99.5%` of probes | Stretch target: 99.9%. |
| Schema validity | 100% of published snapshots | Hard gate before publishing. |
| Deploy | p95 `<= 5 min`; `>= 99%` of runs succeed | Dashboard workflow. |

The dashboard shows the current SLI next to the rolling 30-day attainment and a
daily bar series. It declares an objective met after at least 7 days with data;
before that it shows a "collecting" badge.

Error budgets for reference:

| Target | Allowed per 30 days |
| --- | --- |
| 99% | 7h12m |
| 99.5% | 3h36m |
| 99.9% | 43m |

## Checking the snapshot

```bash
seraph slo                              # reads <out_dir>/state.json
seraph slo --state path/to/state.json
seraph slo --json                       # machine-readable report
```

The report covers freshness, collection, and the rolling attainment when
history is present. The 24-hour uptime line is informational: it summarizes the
monitored services, not seraph's own availability.

## History and attainment

`seraph sync` merges a small daily history into `state.json` (`slo_history`).
The snapshot keeps 30 UTC days; older days are dropped.

- **Freshness is time-weighted.** Each gap since the previous snapshot is
  attributed to the days it spans. The first 30 minutes of the gap are within
  target and the remainder is stale, so attainment is `pass seconds / total
  seconds`.
- **Collection is source-weighted.** Each run adds `sources.ok` and
  `sources.failed` to the current day, so attainment is `successful sources /
  attempted sources`.
- **Attestation starts at 7 days.** The dashboard and `seraph slo` only declare
  the objective met after at least 7 days with collection data.

History starts with the first collection after this feature is deployed; there
is no reliable backfill. If a run cannot read the previous snapshot, the
history starts fresh.

## Error budget policy

- Burn more than 75% of a monthly budget: pause feature work and fix
  reliability before adding scope.
- Burn 100%: write a short postmortem (cause, impact, one action) and re-check
  the target.
- Review the report weekly (5 minutes) and revisit targets monthly. A target
  that is trivially met is a signal to tighten it; a target that is never met
  needs a design change, not a lower bar.
- Source failures count against the collection SLI but never against
  availability: fail-soft is intentional.

See [OPERATIONS.md](OPERATIONS.md) for deployment and [ARCHITECTURE.md](ARCHITECTURE.md)
for the data flow.
