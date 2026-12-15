# Changelog / 更新日志

All notable changes are documented here. Versions follow the version in `package.json`.

## [0.9.0] — 2026-12-15

### Added / 新增

- Verified parent-child Agent lineage using Codex `session_meta.source.subagent.thread_spawn.parent_thread_id`, including nested agents, missing-parent diagnostics and cycle rejection.
- Separate **direct session costs** and **inclusive descendant task costs**, following the same active time, project, model and pricing filters without double-counting.
- Deduplicate proven ancestor event copies within forked child sessions only when both a copied ancestor header and exact usage-event identity are present; retain independent parallel Agent usage.
- Multi-lane Agent Gantt chart using recorded task-start/finish turn intervals; open turns and timestamp-only fallbacks are visually distinct; verified peak concurrency uses closed turns.
- Observed `spawn_agent` delegation names/times are shown independently when child thread IDs are unavailable; no speculative costs are assigned.
- Task attribution CSV with parent/root IDs, depths, usage, known-price subtotal and missing-price indicators.
- Privacy-safe extraction of role, agent path and nickname (suppress user-supplied task labels when `--hide-titles` is enabled).

### Compatibility / 兼容与限制

- Usage index bumped from v3 to **v4**: first launch requires a one-time full local JSONL rescan.
- No weak inference from copied fork headers, workspace names or overlapping timestamps. Missing parent/thread metadata stays explicitly unresolved.
- Task lineage does not imply exact API wall-clock latency; incomplete event logs are marked as such.

## [0.8.0] — 2026-12-14

### Added / 新增

- A native **Appearance** dialog with live previews for six theme presets: Quiet, Business, Forest, Sci-Fi (dark), Oriental paper, and Solid Minimal.
- Eight independently selectable accent colors and an automatic preset color.
- Eight background modes: solid, gradient, subtle animated ambient light, texture, glass scene, paper, sci-fi stars/grid and no decoration.
- Optional CSS-only motion, off/subtle/normal intensity, four glass blur levels, and compact/comfortable density.
- Respect system `prefers-reduced-motion`; static colors and charts remain available when animations are disabled.
- Persist settings instantly in the browser and in a local profile file through a token-protected same-origin `/api/appearance` GET/POST endpoint, ensuring themes survive randomly assigned HTTP ports.
- New `src/web/appearance.js`, `src/web/appearance.css` and `src/appearance-store.mjs`; no external assets, fonts or npm packages.
- Tests for preset switches, persistence and reload, validation, reduced motion, reset, HTTP security, and existing dashboard functionality.

### Safety and compatibility

- No changes to Codex JSONL parsing, session merging, token accounting, pricing calculations, v3 usage indexes or CSV results.
- Appearance data contains no Codex sessions, source paths, API keys or credentials and is never sent to third-party services.

## [0.7.3] — 2026-12-03

### Fixed: false missing-session warnings / 修复历史路径误报

- Audit-backed fix for stale v3 index keys caused by JSONL ↔ Zstandard format replacement or source moves.
- Verify exact full session ID and every old event's fingerprint, timestamp, model, date, hour, input/cached/output/reasoning counters and multiplicity against *accepted live* events before retiring redundant history.
- Do not persist fully superseded stale paths; preserve genuine independent historical segments and ambiguous/partially covered entries.
- Correct warning terminology: distinguish unresolved old index paths from unique session IDs and successfully retired redundant paths.
- Create a timestamped local backup of the original index before any verified pruning; skip persisting the migration if backup creation fails.
- Cover JSONL/Zstd migration in both directions, moves, multiple stale paths sharing one ID, partial sources, mismatched models, unavailable history, parse errors, and hot-scan stability with synthetic regression tests.
- No changes to original Codex logs, token pricing, or v3 index format.


## [0.7.2] — 2026-11-29

### Changed / 优化

- Display the exact, locale-grouped integer in the featured **Total Token usage** metric instead of rounding to millions or billions.
- Tune responsive numeric typography so multi-billion-token totals remain readable on desktop and mobile, with no intentional truncation.
- Keep secondary metrics and chart labels compact; no change to token accounting, API pricing, filters, or index format.
- Add rendering and CSS regression tests covering large values and zero.

## [0.7.1] — 2026-11-29

### Fixed / 修复

- Prevent the icon-only refresh button from expanding its content to a full text label after loading and overlapping **Export CSV**.
- Keep a fixed 36px refresh control; preserve its icon for all scan states.
- Use accessible busy labels and optional rotation while scanning, honoring reduced-motion settings.
- Normalize topbar button flex sizing and responsive spacing.
- Add tests for the toolbar DOM/CSS contract, loading states, and rejected report requests.
- No changes to the Codex log parser, API pricing, or v3 local index.

## [0.7.0] — 2026-11-29

### UI redesign / 界面重构

- Rebuild the overview layout around a three-metric hierarchy: total Token usage, cache hit rate, and API-equivalent cost with embedded cache-savings summary.
- Move scan diagnostics to a small native details disclosure; keep genuine errors visible.
- Make advanced project/model/search filters collapsible, with visible active-filter summaries and a working reset action.
- Simplify the navigation, typography, spacing, sidebar footer and header actions.
- Keep Token and API cost charts side by side on desktop, with a compact top-three model legend and expandable remainder.
- Replace long duplicate overview tables with model-share and recent-conversation previews, linking to the corresponding full analysis pages.
- Place hourly-detail and cache-composition sections inside accessible, native disclosure elements.
- Introduce `src/web/design.css` as a separate design-system stylesheet served by the existing local HTTP server.
- Add tests for filter visibility/reset, navigating from overview summaries, CSS asset serving, responsive layout contracts, and preserving the hourly breakdown.
- **No changes to the accounting engine, local index format, credentials, or network access.**

## [0.6.2] — 2026-11-29

### Changed / 优化

- Do not treat successful same-ID segment reconciliation as a scanner warning.
- Hide verbose successful-merge messages, including those returned by older local server versions.
- Remove routine merge/fork counters from the top subtitle; preserve structured diagnostics in API metadata.
- Keep meaningful scan failures and overlapping-source conflicts visible.
- Add regression coverage for the warning-banner behavior. No changes to usage accounting or index format.

## [0.6.1] — 2026-11-29

### Added / 新增

- A dedicated **Specify one day** option in the Time range dropdown, with a single native date picker.
- Consistent single-day filtering across metrics, 24-hour Token/cost trends, hourly detail and CSV export.
- Invalid-date handling and independent persistence of single-day versus custom-range controls.
- Automated regression tests for day selection, cross-mode switches, empty days and invalid dates.

### Scope

Frontend only: no changes to token calculation, on-disk index format or outbound connections.

## [0.6.0] — 2026-11-29

### Critical accuracy fixes

- Treat the **first** `session_meta` as authoritative, preventing copied parent headers in forked rollouts from overwriting a fork's own session identity.
- Replace largest-file-wins session deduplication with **event fingerprint reconciliation**: identical/prefix copies are deduplicated and independent, non-overlapping segments are merged.
- Report ambiguous same-ID overlapping sources instead of silently double-counting them.
- Preserve model, local date and hourly usage attribution while combining split sessions.
- Expose detected copied-parent headers, reconciled segments, duplicate token events and ambiguous source counts for diagnosis.
- Strengthen cached file validation using ctime and distributed sampled fingerprints.
- Upgrade local derived usage index to **v3**. The first start scans existing logs again; prior v1/v2 indexes remain untouched and are deliberately not trusted for automatic identity migration.
- Add regression tests for fork+parent header sequences, time-disjoint segments, duplicate copies, conflicting overlaps, append-resume, and index migration.

### Privacy

The local v3 index stores per-token-event metadata (timestamp/model/usage and hashed counter fingerprint) to prove deduplication. No original conversation text, tool output, source code, or credentials are transmitted or stored in that index.

### Remaining limitations

Ambiguous overlapping sequences and some damaged/multi-frame compressed archives still require manual reconciliation; the application must report unresolved conflicts rather than claim perfect historical completeness.

## [0.5.4] — 2026-11-29

### Fixed / 修复

- Fix shrinking "All time" usage when older Codex rollout logs are compressed into `.jsonl.zst` or move out of the scanned folders.
- Parse compressed Zstandard JSONL files with streaming Node.js native decompression (Node 22.15+); reparse changed archives, cache unchanged ones.
- Retain missing-source derived totals locally and mark them as historical cache instead of silently removing sessions.
- Choose the most complete duplicate rollout for a session ID instead of blindly choosing the newest file modification timestamp.
- Flag session rollback/truncation and retain the last-known usage high watermark, with explicit warnings.
- Warn about unreadable source folders, missing scans and log-level read errors, and detect all-time token total regressions against the prior local index.
- Add `--drop-missing` to deliberately purge unavailable-source cached history.
- Add regression tests for compression, archive movement, missing-source retention, duplicate copies and overwritten logs.

### Privacy / 隐私

Local derived-index data may now remain after original JSONL files disappear. It contains session identifiers, project paths, and optional short titles. Users can purge it via `--drop-missing` or by deleting local index files. **No remote upload of these records is introduced.**

## [0.5.3] — 2026-11-23

### Changed / 优化

- Both usage and API cost charts start horizontally scrolled to the rightmost (newest) time period.
- Preserve manually selected historical positions during automatic refresh; charts already at the right edge continue following new data.
- Reset both charts to newest on filter changes or when returning to the overview.
- Added regression tests for independent chart positioning, refresh behavior, and non-overflow cases.
- No new dependencies, network behavior, or local index migration.

## [0.5.2] — 2026-11-23

### Added / 新增

- Smooth hover expansion, brightness and shadow feedback on stacked model chart segments.
- Model-linked highlighting across both charts and their legend swatches.
- Cursor-following, viewport-constrained floating tooltip with per-period model breakdown: tokens, cached/uncached input, output and reasoning tokens, cache hit ratio, API-equivalent USD cost, estimated cache savings, and share of the period.
- Keyboard focus and click/tap-to-pin interaction with Escape dismissal.
- Reduced-motion CSS behavior for accessibility.
- Tests for precise hover updates, missing-price messaging, tooltip escaping and interaction behavior.

### Notes / 说明

- Presentation-only change; **no modified token accounting, pricing, local index or outbound networking**.
- User-supplied model text is HTML-escaped before display.


## [0.5.1] — 2026-11-23

### Changed / 布局改进

- Place the two usage trends **side by side** on desktop (Token on the left, API-equivalent cost on the right).
- Move the model color guide to the **top-right inside each chart card**, replacing the oversized separate legend card.
- Use compact two-column legend labels with model color, name and metric-specific percentage.
- Preserve the same model colors across charts while distinguishing Token share from known-cost share.
- Provide expandable additional-model entries and responsive one-column layout on smaller displays.
- Reduce horizontal chart padding and unnecessary hour labels to improve side-by-side readability.
- Updated Chinese/English READMEs and layout regression tests; no token-accounting or pricing changes.

## [0.5.0] — 2026-11-23

### Added / 新增

- Token trend chart with stacked, consistently colored segments for each model.
- API-equivalent cost trend chart with matching model colors, independent cost axis and tooltips.
- Hourly charts (24 bins) when selecting **Today** or a custom date range with the same start/end date.
- An hourly table showing input, cached input, output, total tokens, cache-hit ratio, estimated costs and models.
- Time-aware grouping: daily (2–31 days), weekly (32–180 days), monthly (longer).

### Changed / 调整

- Local usage-index schema upgraded from v1 to v2 to store per-model hourly derived usage.
- Existing users get a **one-time complete rescan** on first launch of v0.5.0; source Codex JSONL logs are not modified.
- Both charts clearly flag missing model prices rather than treating unknown prices as zero.
- Model colors are consistent across both charts and legend.
- Updated Chinese and English READMEs, project description, and version metadata.

### Notes / 说明

- Hourly data is derived from **local timestamps of actual token events**, not approximated from day totals.
- Hourly details currently appear in the UI. CSV export remains grouped by date/model/session.
- Cost is an **API-equivalent estimate**, not actual ChatGPT subscription charges.

## [0.4.0] — 2026-11-23

- Today and custom inclusive date ranges, with local-calendar filtering and validation.

## [0.3.0] — 2026-11-22

- Streaming large JSONL logs, append-only resume and local derived-statistics index.
- Improved user-message compatibility and scan-status diagnostics.

## [0.2.0] — 2026-11-22

- Built-in Standard API-equivalent pricing, explicit unknown-price handling, project model drill-down.
- Neutral light UI design.

## [0.1.0] — 2026-11-22

- Initial local-only Codex usage dashboard, project/model/session/date breakdowns and CSV export.
