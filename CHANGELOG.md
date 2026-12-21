# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Production container image: multi-stage Hugo + Go build, unprivileged nginx
  runtime, in-container collector loop, `/healthz`, and Docker/Make targets.
- Docker Hub image workflow for `edge` and `v*` tags, plus a tag-driven GitHub
  release workflow with Linux amd64/arm64 archives and checksums.
- Go module, Cobra CLI, and `version`, `sync`, and `validate` commands.
- YAML catalog schema with pack loading, validation, and duplicate detection.
- Snapshot schema with atomic writes and schema versioning.
- Statuspage collector with bounded concurrency, per-attempt timeouts, retries
  for transient failures, component scoping, and per-service error handling.
- status.io, service-specific JSON (Slack, Stripe, AWS, and GCP), and RSS
  collectors.
- `probe` collector for official health endpoints: 2xx is operational, 5xx is
  degraded, and 4xx or network errors are unknown, with latency recorded.
- Initial 50-service catalog covering cloud, AI, social, streaming, gaming,
  ecommerce, payments, and messaging, with an `ai` category.
- Catalog discovery (`catalog inspect`) with draft YAML generation and a
  read-only source health audit (`catalog audit`).
- Clickable service cards that open the official site, layered component
  shadows, and a reduced-motion-aware ember backdrop.
- Animated All/Favorites segmented control and EN/pt-BR switch with smooth
  transitions, accessible state, and a reduced-motion fallback.
- Optional `status_url` on service cards, with `official_url` as fallback;
  GitHub now links to its status page.
- Collapsible category sections with persisted state, attention badges, and an
  overview with service/status/category counts.
- The Operational, Attention, and Outage overview cards filter services; the
  Services card clears the filter and Categories toggles collapse state.
  Filter changes use a reduced-motion-aware view transition.
- Relative update age with a stale indicator at 20 minutes, a manual snapshot
  refresh button, and a direct link to the Dashboard workflow.
- History retention across runs (up to 288 points per service) and a 24-hour
  availability ranking on the dashboard.
- Installable PWA shell with manifest, icons, service worker, and offline
  fallback for assets and the latest snapshot.
- Local-only favorite backup/share controls: JSON export/import and a link
  containing only public service slugs, plus an explicit privacy notice.
- Named favorite collections with local switching, creation, rename, delete,
  and collection-scoped export/share.
- `seraph catalog add` and `make catalog-add` for validated YAML catalog edits.
- Category and region tags on service cards; the region filter only appears
  when more than one region is available.
- Configuration file with `SERAPH_*` environment overrides.
- Static bilingual dashboard (English and Brazilian Portuguese), built with
  Hugo.
- Docker Compose development stack with Hugo live reload and a collector loop,
  plus `dev/*` and site targets in the Makefile.
- Cloudflare Worker dispatcher for scheduled GitHub Actions runs.
- CI pipeline with lint, tests, coverage gate, build, and vulnerability scan.
- Project tooling: Makefile, lefthook, golangci-lint, and Dependabot.
- Official incident details on degraded and outage cards: an alert icon shows
  the summary, affected components, and duration in a tooltip on hover and opens
  the service details on click.
- Active-incident banner with per-service chips and a one-click attention
  filter.
- Deep links per service (`#slug`) with a copy-link action and card highlight.
- Incident panels link to the official incident, show a localized impact badge,
  and distinguish scheduled maintenance from incidents.
- "Changed since last visit" badge and filter, backed by `localStorage`.
- Status changes are announced through an `aria-live` region.
- `/` focuses search, `Esc` clears it, and the header shows a refresh countdown
  that pauses when the tab is hidden.
- Incident timeline with the recent official updates (status, body, and time).
- Tab title and favicon flag active incidents.
- Shareable view state: region, view, status filter, and search are encoded in
  the URL.
- Per-card 24-hour availability shown next to latency.
- `Ctrl/Cmd+K` command palette and `j`/`k` card navigation (`s` favorites,
  `d` opens details, `Enter` opens the status page).
- Snooze an active incident locally: it leaves the banner and tab indicator
  until it resolves, while the card still shows the real status.
- Upcoming scheduled maintenance windows from Statuspage, shown in the banner,
  on cards, and in the service details.
- Per-service details modal with status, source, incident timeline, upcoming
  maintenance, 24-hour history, latency, and official links.
- Keyboard shortcuts help overlay (`?`).
- Explicit sort control (status, name, latency, availability, recently changed),
  persisted in the URL.
- Status pre-filter buttons below the toolbar (all, operational, attention,
  outage, changed), with a compact sort menu.
- Expanded the catalog to 75 services with official Statuspage sources across
  cloud, AI, telecom, messaging, payments, ecommerce, streaming, and social
  (Fly.io, Upstash, Box, 1Password, Cohere, Groq, Mistral, Pinecone, ElevenLabs,
  Telnyx, Sinch, Bird, Coinbase, BigCommerce, Vimeo, Pinterest, and more).
- Expanded the catalog to 100 services, adding the `banking` and `transport`
  categories (PagBank, Cielo, EBANX, Pagar.me, Klarna, Wise, Uber, and more)
  plus AI, cloud, ecommerce, and social status pages (Baseten, Writer,
  Fireworks AI, Linode, Scaleway, CockroachDB, PlanetScale, Temporal, Airtable,
  Etsy, Medium, and more).
- Reliability (SLO) panel on the home page with current freshness and
  collection SLIs, rolling 30-day attainment, a daily trend, the error budget,
  and the 7-day attestation rule; `state.json` now carries a 30-day
  `slo_history`.
- Added `seraph slo` to report snapshot freshness, collection health, and
  24-hour service availability against the documented SLOs, plus bilingual
  `docs/SLO.md` and `docs/SLO.pt-br.md`.
- `statuspage` sources now accept `exclude_components` to ignore retired regions
  or legacy components a provider leaves stuck at `major_outage`, so they no
  longer pin a service to `major`.

### Changed

- The incident timeline opens in the service details modal instead of expanding
  the card and stretching its grid row.
- The overview cards are now a read-only summary; status filtering lives in the
  pre-filter pills below the toolbar.
- The container build now targets the internal `seraph.localhost` origin; no
  public DNS name is required.
- `make preview` now serves the built site in the background and returns the
  terminal, with `preview/logs`, `preview/status`, and `preview/stop` targets.
- The ember backdrop now spans the whole document instead of only the first
  viewport.
- Unexpected HTTP errors on service cards now read like
  `HTTP 403 Forbidden: the source blocks automated access` instead of the bare
  `unexpected status 403`, with hints for `401`, `403`, `404`, and `429`.
- Replaced Cielo's status source, which is Akamai-blocked and always answers
  `403`, with six banks whose Statuspages are actually readable — Brex, Cash
  App, Chime, Mercury, Monzo, and Robinhood — bringing the `banking` category to
  seven services and the catalog to 105.
- Elastic Cloud now excludes the retired AWS Bahrain (`me-south-1`) region,
  which had been reporting `major_outage` indefinitely and pinning the service
  to `major`.

### Fixed

- The snapshot error banner stayed visible because its `display: flex` rule
  overrode the `hidden` attribute; `[hidden]` now always hides elements.
- Segment now uses its canonical Statuspage API host so a local DNS sinkhole
  returning `0.0.0.0` cannot produce a false `unknown`.
- Category attention badges now separate major (red), degraded (amber), and
  unknown (gray) counts instead of one aggregate amber badge.

[Unreleased]: https://github.com/fabianoflorentino/seraph/commits/main
