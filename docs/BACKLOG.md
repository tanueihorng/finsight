# FinSight Product Backlog

> Product requirements index for FinSight and Kestrel. Execution scheduling, blockers and verified completion live in the investment workspace harness when present.
> Maintained by both human developers and AI coding agents (Claude Code, Codex, Antigravity).

---

## Merged implementation — 2026-10-27

Completed and verified on **2026-10-27 SGT** in `feature/open-features`.
Merged into `main` in `d9ee5c8` after local source review and full integration verification.
Verification: **213 unit, 111 agent and 253 browser tests passed**; one existing live-fixture test skipped.
Evidence in the investment workspace: `harness/runs/20261026T171956Z-IBKRTRADES-001-3d89b74e/REPORT.md`.
Chat deletion spacing follow-up: `harness/runs/20261026T172308Z-CHATDELETE-001-06bb7ec1/SPACING-FIX.md`.

| Spec | Completed feature | Execution task | Status |
|---|---|---|---|
| [FEAT-003](features/FEAT-003-kestrel-chat-deletion.md) | Chat deletion, `/delete`, `/clear` and bulk clear | `CHATDELETE-001` | Merged — verified |
| [FEAT-005](features/FEAT-005-prompt-cache-optimization.md) | Prompt-cache optimization with synthetic measurement | `PROMPTCACHE-001` | Merged — verified |
| [FEAT-006](features/FEAT-006-new-symbol-trade-sheet.md) | New-symbol purchases through the trade sheet | `TRADENEW-001` | Merged — verified |
| [FEAT-007](features/FEAT-007-account-transfers.md) | Account transfers preserving lots, FX and undo | `TRADEXFER-001` | Merged — verified |
| [FEAT-008](features/FEAT-008-ibkr-trade-import.md) | IBKR fill preview and duplicate detection | `IBKRTRADES-001` | Merged — verified |

The Kestrel panel redesign and search-provider picker (`KESTRELUI-001` / `SEARCHUI-001`) were reconciled and verified on 2026-10-28. The existing design was already integrated; this revision includes a docked-rail correction. The full browser rerun passed 259 tests with one skipped. See `harness/runs/20261028T033406Z-KESTRELUI-001-b6b7fc11/RUN.md` in the investment workspace.

## Delivered on `main`

| Feature | Execution | Merged |
|---|---|---|
| [FEAT-029](features/FEAT-029-answer-number-check.md) Kestrel answer number check and verification loops (ledger property tests, `verify:diff`, `/verify` skill, REVIEW.md, faster CI) | `VERIFY-001` | PR #16 (`ac734f6`), 2026-11-30 |
| Reporting integrity: FX gaps, malformed holdings, ticker merging, real dates, radar breaches; thesis weights while an FX rate is missing | `AUDITFIX-003` | PR #13 (`8d2d286`) and PR #18 (`6f7e464`), 2026-11-30 |
| Ledger and import integrity | `AUDITFIX-002` | PR #12 (`9c6ae91`), 2026-11-18 |
| [FEAT-018](features/FEAT-018-etf-look-through.md) ETF look-through, overlapping issuer exposure and single-issuer stress, first slice (synthetic fixtures, no provider) | `LOOKTHROUGH-001` | PR #7 (`c636b06`), 2026-11-17 |
| [FEAT-015](features/FEAT-015-process-tools.md) Process tools: returns after costs, valuation column, cost-basis review, event radar, weekly digest (on demand), backtester with paper promotion | `PROCESSTOOLS-001` | PR #8 (`81d6247`), 2026-11-17 |
| [FEAT-017](features/FEAT-017-process-panels.md) Process panels: policy guardrails, thesis tracker, decision log view | `GUARDRAILS-001` | PR #8 (`81d6247`), 2026-11-17 |
| Kestrel research tools: SEC Form 4, FINRA short interest, technical indicators, DCF / reverse DCF, peer comparison; Council evidence items (key-less part of [FEAT-011](features/FEAT-011-agent-data-sources.md)) | `KESTRELTOOLS-001` | PR #4 (`21cac17`), 2026-11-17 |
| [FEAT-020](features/FEAT-020-portfolio-sandbox.md) Portfolio Sandbox | `SANDBOX-001` | `3ae8879`, 2026-11-11 |
| [FEAT-014](features/FEAT-014-quant-engine.md) Quant Engine milestones 1 to 4 (engine, saved runs, robustness checks, Quant Lab) | `QUANT-001` | PR #3 (`117e89c`), 2026-11-11 |
| [FEAT-012](features/FEAT-012-paper-trading.md) Paper trading: REAL/PAPER books, Alpaca paper orders, trade desk, Kestrel paper orders | `PAPER-001` | `aa373b7`; desk and security fixes `bc26969`, 2026-11-01 |
| [FEAT-010](features/FEAT-010-market-discover.md) Market Discover: movers and earnings, US market movers, US IPO calendar | `DISCOVER-001` | `cefd2ff`, 2026-10-31 |
| [FEAT-009](features/FEAT-009-kestrel-terminal-redesign.md) Kestrel terminal redesign | `KESTRELUX-001` | PR #1 (`f215b4c`), 2026-10-29 |
| In-chat stock price charts, source-bound to historical closes | `CHATCHART-001` | On `main` |
| Smarter visual selection, richer charts, exposure views, safe navigation/alert drafts; demo defaults to supported views | `UIUPGRADE-001`, `DEMOPARITY-001` | `dc8a7c9` |

## Open work

| Feature | Execution | What is still open |
|---|---|---|
| Council research reliability and source grounding ([FEAT-002](features/FEAT-002-investment-council-lenses.md)) | `COUNCILQUALITY-001` | Fixes so far are on `main` (`11f7f04`, 2026-11-02, plus the 2026-11-03 follow-ups). Open: live web-search use, the equal-source Balanced comparison, primary fund evidence, qualitative verification and the AMD turn-budget issue |
| [FEAT-018](features/FEAT-018-etf-look-through.md) ETF look-through, later slices | `LOOKTHROUGH-001` | Live issuer data and the Kestrel tool |
| [FEAT-014](features/FEAT-014-quant-engine.md) Quant Engine, later milestones | `QUANT-001` | Not selected; correctness of the existing tools comes first |
| [FEAT-015](features/FEAT-015-process-tools.md) Process tools | `PROCESSTOOLS-001` | Kestrel integration deferred |
| `CHATCHART-001`, `UIUPGRADE-001` | — | Live-provider chart qualification and broader model qualification |

## Council delivered — 2026-10-29

[FEAT-002](features/FEAT-002-investment-council-lenses.md) / `MULTIAGENT-001`: merged into `main` in `d06cabf`. Generic installations remain default off. Council uses DeepSeek Flash with thinking off; no investment-performance advantage is established. Verification at merge: 262 browser checks and 3 real-backend council checks passed, one existing live-fixture check skipped; 216 unit, 130 agent plus secret scan, typechecks and build consistency passed.

## Context routing enhancement — 2026-10-29

`CONTEXT-001` / [FEAT-002](features/FEAT-002-investment-council-lenses.md): on `main` (`4e1aa3b`). Explicit question subjects drive verified instrument/quote retrieval before specialists. Chart context stays optional, references and comparisons are supported, and ambiguity/outages cannot silently substitute another company. Verified with 145 agent + secret scan, 216 app unit tests, typechecks and 4 real-backend browser tests. Broader `COUNCILQUALITY-001` stays open.

## Portfolio review workflows

First releases implemented on `feat/portfolio-review-workflows` under `REVIEWFLOW-001`.
The isolated synthetic browser verifies all three entry points.

| Spec | Workflow |
|---|---|
| [FEAT-019](features/FEAT-019-thesis-change-review.md) | Filing evidence, deterministic metric comparison and saved thesis baselines |
| [FEAT-021](features/FEAT-021-broker-statement-reconciliation.md) | Read-only IBKR closing positions and native-currency cash comparison |
| [FEAT-030](features/FEAT-030-decision-follow-ups.md) | Dated follow-up checks, owner-recorded outcomes and retained decision context |

## Warren Mode

[FEAT-031](features/FEAT-031-warren-mode.md) / `WARREN-001` and `WARRENVALUE-001` are
implemented on `feat/warren-mode`. Use `/warren TICKER` for a captured owner’s review,
a skeptical pass, an intrinsic-value range and a margin-of-safety check when the
evidence supports it. A FinSight detail entry point remains a future slice.

## Deferred proposals

| Spec | Proposal | Execution relationship | Gate |
|---|---|---|---|
| [FEAT-001](features/FEAT-001-ibkr-mcp-integration.md) | IBKR MCP integration and live sync | Deferred architecture captured alongside `MULTIAGENT-001`; distinct from CSV import | Explicit user selection and verified design |
| [FEAT-028](features/FEAT-028-ibkr-flex-sync.md) | IBKR Flex Query sync: fetch trades, dividends and balances with a read-only Flex token, preview and confirm through the FEAT-008 import, match by IBKR execution ID | Reuses FEAT-008; feeds FEAT-021; covers the read-only sync part of FEAT-001. Do not copy Sure's AGPL client | Explicit selection. Synthetic XML and a fake Flex server first; real account is a separate owner action |
| [FEAT-011](features/FEAT-011-agent-data-sources.md) | Agent data sources: insider/13F/congress/short interest, news, fundamentals cross-check, GDELT, EDGAR MCP servers (no sentiment) | None yet; feeds the paper-trading agent | Explicit user selection |
| [FEAT-016](features/FEAT-016-evidence-bound-memory.md) | Evidence-bound Kestrel memory and session handoff | Assessment and proposal only; reconcile feature numbering across branches | Explicit user selection, agent spec reconciliation and verified design |
| [FEAT-022](features/FEAT-022-historical-stress-replay.md) | Replay a fixed portfolio and a Sandbox draft through the same historical window | Builds on FEAT-020 and existing history retrieval | Explicit selection. Start with one USD account and frozen synthetic prices |
| [FEAT-023](features/FEAT-023-portfolio-checkpoints.md) | Save and compare portfolio snapshots to explain changes in cash, holdings and weights | Uses account snapshots | Explicit selection. Start with one account and native currency |
| [FEAT-024](features/FEAT-024-kestrel-image-optimization.md) | Resize and recompress chat images once at upload; vision brains get the small copy, the original is kept | From the [agent capability evaluation](architecture/agent-capability-eval.md) (criteria 13, 15). Large images likely fail on Claude brains (not reproduced) | Explicit selection. Recommended first of the agent gaps. Paid checks need approval |
| [SPEC FR-5](../agent/docs/SPEC.md) | Durable background task queue: leases, per-step checkpoints, resume and cancel | Specified in the agent SPEC, never built. From the [agent capability evaluation](architecture/agent-capability-eval.md) (criterion 3) | Only together with background or scheduled tasks (SPEC §15 L2 triggers). Needed by FEAT-026 release 2 |
| [FEAT-025](features/FEAT-025-kestrel-done-check.md) | Done check: before answering, check the draft against the question and the evidence, fill one gap or name what is missing, and label the answer Complete / Partial / Couldn't verify | Brings the Council's readiness idea to ordinary chat | Selected by the owner 2026-12-05 and implemented on `claude/project-thread-57aefn` (merge pending). The model check ships off (`doneCheck` / `KESTREL_DONE_CHECK=1`) until the live cost sample is approved |
| [FEAT-026](features/FEAT-026-watches-and-news-alerts.md) | Watches the user saves: earnings ahead, new filings, valuation thresholds, sell-condition checks and major-news alerts, notifying once per event with evidence. Never trades or changes records | Release 1 extends FinSight alerts. Release 2 needs `GUARDRAILS-001` and SPEC FR-5. Release 3 needs a FEAT-011 news source | Explicit selection. Start with release 1 (code-checked, no model cost) |
| [FEAT-027](features/FEAT-027-modern-web-platform-ui.md) | Use built-in browser features for the UI: native `<dialog>` and popovers instead of the custom modal focus code, colour scheme tied to light/dark mode, standard scrollbars, CSP. Also fixes VWAP, pivots and the volume profile resetting at the browser's midnight instead of the exchange's | From a 2026-11-16 audit against Chrome's Modern Web Guidance | Explicit selection. Decide the browser support policy first. Release 1 (day-boundary fix) is a correctness fix and comes first |

Agent capability evaluation, 2026-11-15: Kestrel was checked against a 31-item agent-framework checklist (22 built, 4 partial, 2 missing, 3 not needed). Results, reasons and a learning guide to how the agent is built are in [agent-capability-eval.md](architecture/agent-capability-eval.md). FEAT-024 and the SPEC FR-5 row came from it; FEAT-025 and FEAT-026 came from the follow-up discussion about goals and acting on the user's behalf.

---

## 🧊 Ideas & Icebox (Brainstorming)

Exploratory concepts under review; requires an RFC/spec before moving to the Backlog.

| ID | Concept | Description |
| :--- | :--- | :--- |
| **IDEA-001** | Portfolio PDF Memo Export | One-click export of portfolio state, thesis reviews, and Kestrel notes as a clean PDF memo. |
| **IDEA-002** | Look-Through ETF Exposure | Expanded in [FEAT-018](features/FEAT-018-etf-look-through.md). |
| **IDEA-003** | Multi-Broker Aggregation | Extending the MCP Client architecture to support Alpaca and Webull alongside IBKR. |
| **IDEA-004** | Voice Input for Kestrel | Web Speech API integration in the composer for dictating research prompts. |

---

## Integrated milestones

| ID | Feature | Completion Date | Evidence / Release |
| :--- | :--- | :--- | :--- |
| **AUDITFIX-001** | Research validation, SEC pacing and [paper approval recovery](features/FEAT-012-paper-trading.md) | 2026-11-12 | Integrated from `5bd0629`. Verified with app and agent tests, Chromium and a fake broker. |
| **SANDBOX-001** | [Portfolio Sandbox (FEAT-020)](features/FEAT-020-portfolio-sandbox.md) | 2026-11-11 | Merged into `main` at `3ae8879` with verified preview and override validation (`449d717`, `55bb9b4`). |
| **CORE-001** | Kestrel Research Agent Core | 2026-10-24 | Initial release with DeepSeek, Haiku, Claude Code brains, 35 tools. |
| **IUI-001** | Intelligent UI Views | 2026-10-26 | Interactive cards and data tables via `render_ui`. |
| **START-001**| Kestrel Briefing Start Screen | 2026-10-26 | Intraday charts, mover tiles, and dynamic jump list. |
| **KEFFORT-001**| Thinking Effort Control | 2026-10-26 | Slider integrated at `0221396`, then replaced by the pill menu at `a73e6da`. |

---

## Planning contract

[AGENTS.md](../AGENTS.md) contains coding instructions; this page indexes requirements.
In the investment workspace, the harness queue owns execution order, dependency/blocker state,
stop conditions and verified completion. The current user request overrides queue order.
Feature specs describe intended behavior; unchecked criteria and draft ideas do not authorize work.

Link selected features to their execution IDs. Update the relevant spec/backlog and workspace
packet/queue at completion, using evidence from the actual checkout. Record integrated changes
in [CHANGELOG.md](../CHANGELOG.md), distinguishing verification, merge and deployment.
Standalone clones use this backlog and explicit user requests without depending on workspace files.


Modal layering correction (MODALLAYER-001, 2026-10-27): verified in serving main checkout and committed on main at `5f2dda1` and reconciled into feature/open-features. Setup exit controls remain above Kestrel. Routine bug fix; no new feature scope.

Integration evidence in the investment workspace: `harness/runs/20261026T180610Z-FEATURESHIP-001-b6b72115/REPORT.md`. The final source includes the deferred-autofocus repair and static cache shellv52.

Canonical and symlinked-worktree build artifacts are now reproducible through esbuild dependency identity preservation. Both build checks pass60 files and the normalized bundle passes the full integration suite. Deployment/restart remains separate.


## Context routing delivered in isolated preview — 2026-10-29

`CONTEXT-001`: code4e1aa3b/docs861e937 in feature/investment-council; preview8004 uses PR1 UI9cd2414 plus this backend. Explicit question companies override optional chart context; names/comparisons, matching quotes and reference/ambiguity handling verified.145 agent + secret scan,216 unit,typechecks/build64 and4 real-backend browser tests pass. Live AMD/TSM synthetic check passed routing at ledgerUS$0.011918256. No PR merge/push or personal deployment. Preserve separate observability edits and reconcile before integration. COUNCILQUALITY-001 remains open. Workspace evidence: harness/runs/20261029T085519Z-CONTEXT-001-eee356cb/REPORT.md.


### Council answer quality and depth — recorded2026-10-29

`COUNCILQUALITY-001` remains priority1/open. User-requested detailed issue capture
adds AMD-DEPTH-01: correct company routing still yielded quote-only analysis,
no specialist research, unsupported trend/valuation claims, prose arithmetic,
repeated specialist contributions and an overconfident completion label.
Acceptance requires actual bounded evidence collection, useful supported
business/valuation/risk/portfolio detail and separate research-readiness states.
The existing workspace council quality contract holds evidence and regressions;
this is backlog capture, not another implementation or release claim.
