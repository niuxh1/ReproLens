# Changelog

## 0.4.0 - 2026-11-30

### Added

- Experiment matrix: expand one claim into a bounded `seed x dataset` grid, then verify the aggregate (mean, spread, 95% interval) instead of a single sample.
- Statistical significance for verification: `repeat_count` and `significance` (`directional` / `repeated`) are recorded on every `Verification`.
- Stricter reproduction conclusion: `NOT_REPRODUCED` now requires a repeated, stable divergence; a single mismatch is downgraded to `INCONCLUSIVE`.
- Job queue with bounded concurrency, observable snapshots, failure isolation, and per-job retries.
- Checkpoint resume: runners receive `REPROLENS_RESUME_FROM` / `REPROLENS_CHECKPOINT`, and the orchestrator injects them on the next attempt when a checkpoint is detected in stdout.
- Structured paper parsing: numbered sections, markdown tables, figure captions, and claim evidence locators (section / table / figure / line / quote).
- Divergence attribution: classifies `randomness`, `environment`, `data`, `hyperparameter`, `evaluation`, and `implementation`.
- Minimal interventions: one variable per intervention, ranked by confidence and cost, never touching the claim, tolerance, or metric definition.
- Autonomous reflection after execution failure and after successful runs whose metric is missing or outside the paper tolerance.
- Bounded reflection policy (`reflection.enabled`, `auto_apply_patches`, `max_rounds`) plus safety-validated automatic patch retry.
- Deterministic reproduction conclusion: `REPRODUCED`, `PARTIALLY_REPRODUCED`, `NOT_REPRODUCED`, `INCONCLUSIVE`, `EXECUTION_FAILED`.
- Reflection records and decision events streamed to Web, TUI, reports, and evidence packages.
- Web new-run controls for autonomous reflection and maximum reflection rounds.
- TUI context fields for autonomous conclusion and reflection count.

### Changed

- Paper ingestion now stores a `structure` summary used by claim extraction and reports.
- Reflection records carry attribution and intervention plans.
- Reports include a reproducibility statistics table, structured evidence tables, and an attribution-aware reflection table.
- Web new-run form exposes matrix seeds and datasets.
- Patch application now supports an audited automatic path (`patch_auto_approved`) while preserving manual approval mode.
- Superseded verification attempts remain in the audit trail but are excluded from the current aggregate verdict.
- Reports include an autonomous conclusion and a reflection/retry table.

### Fixed

- Matrix command rendering no longer duplicates `--seed` when the plan already contains one.
- Reflection retries rewind the plan index so the loop cannot exit with `no experiment plan was executed`.
- A failed single-variable intervention no longer marks the whole project `FAILED`.
- Tolerance comparison uses a small boundary slack so values on the tolerance edge are not misjudged.

## 0.3.0 - 2026-11-27

### Added
- Durable operations with SQLite leases, owner-checked heartbeats, expiry recovery, idempotency request hashes, and conflict semantics.
- Project revision CAS, `ETag` / `If-Match`, and atomic state-transition/event commits.
- Claim provenance validation against PDF page text, with page numbers, quotes, table/figure labels, and mismatch blocking.
- Compound verification criteria (`eq/neq/gt/gte/lt/lte/between`, `all/any`) and run/plan/claim binding checks.
- Full-event report generation, event pagination metadata, and strict query parsing.
- Execution transcript search, stdout/stderr filters, copy/download, CodeAgent streaming, and auto-sized report iframe.
- ZIP package checksums, page/evidence hashes, package schema v3, and corrected workspace snapshot manifest size.
- Deterministic evidence-maturity assessment with hard caps for single runs and host-local execution.
- Main-agent Chinese report summary with model/source/timestamp metadata.
- Printable, responsive HTML report with CSP nonce and allowlist HTML sanitization.
- SSE replay via `Last-Event-ID`, multi-client subscriptions, heartbeats, terminal `done` events, and backpressure handling.
- Docker/SSH streaming output and nested `work_dir` support.
- Production build/start scripts, coverage gate, dependency audit, and cross-platform GitHub Actions CI.
- Security, contribution, and changelog documentation.

### Changed

- HTTP state conflicts now return `409` without mutating the project.
- Validation failures return structured `422` responses.
- Report evidence index excludes original-paper and page-image entries.
- Runtime execution surface is limited to `local`, `docker`, and `ssh`.

### Security

- Upgraded `@fastify/static`, `adm-zip`, `pdfjs-dist`, and `vitest`.
- Replaced regex-only report sanitization with `sanitize-html` allowlists.
- Added SSH host validation and remote work-directory containment checks.

## 0.2.0

- TypeScript migration, Observatory web console, deterministic workflow, PDF visual evidence, evidence ZIP, CodeAgent delegation, and local/Docker/SSH runners.