# Working notes for coding agents

Rules and traps that git, GitHub and `CHANGELOG.md` don't show. Read this before changing code; it applies to Claude, Codex and any other agent.

This page has no status log. Current state lives where it is kept up to date: `git log`, `gh pr list` and `CHANGELOG.md`. Keep this page undated and replace a rule when it changes; don't add history.

Machine-specific setup (where the owner's apps run, their launchers and data folders) is not in this repo. It is in `README.md` in the owner's data folder.

---

## Working rules

- **Generated bundle:** never hand-merge `public/app`. On a conflict, take either side, run `npm run build`, and confirm with `npm run check:web`. Re-check the 390px screenshot baselines after any change to panel order.
- **Merging:** use merge commits. Auto-merge is allowed. Commits carry no AI co-author trailer.
- **Plain `node server.ts`** uses the repo's `data/` folder on port 8000. That is a different browser origin from the owner's app, so their saved layout and sign-in don't carry over. Use it only for development.
- **Claude Code memory** is keyed by the folder a session starts in. A session started in a worktree has its own, empty memory. Codex never reads Claude's memory; it reaches this page through [AGENTS.md](../AGENTS.md).

## Decisions to respect

- **FEAT-028 (IBKR Flex Query sync)** is a deferred proposal. It came from comparing FinSight with Sure (`we-promise/sure`, a household budgeting and bank-sync app). **Sure is AGPLv3 and FinSight is MIT: do not copy, port or translate Sure's code.** Build from IBKR's documentation.
- **Correctness comes before new quant capability**, and commits carry no AI co-author trailer. The owner set both rules earlier.

---

## CI

Workflow: [`.github/workflows/ci.yml`](../.github/workflows/ci.yml). It runs on every PR and on pushes to `main`; pushes that change only docs skip it.

| Job | Runs | First run |
|---|---|---|
| `changes` | Works out whether anything other than `docs/**`, top-level `*.md` or `LICENSE` changed | — |
| `checks` | Typecheck, unit tests with `TZ=Asia/Singapore`, `check:web` | 38 s |
| `agent` | `uv sync --project agent/quant --frozen` on Python 3.12, then `agent:test` (including the secret scan) and `quant:test` | 4 min 18 s; about 1 min expected after the 3.12 pin (the runner's 3.14 compiled numpy for 3 min 9 s) |
| `e2e` | 4 runners; `scripts/e2e-shard.mjs` assigns whole spec files by run time from `web/e2e/durations.json` | 2 min 17 s to 4 min 56 s before; about 3 min 8 s of tests each expected |
| `CI result` | Fails if any job failed or was cancelled; skipped jobs pass | — |

- **Wall time:** about 5 min. The browser suite alone takes about 10.5 min locally on one worker.
- **Caches:** npm, uv, and Playwright browsers keyed on the Playwright version. Only Chromium's headless shell is installed. A newer push cancels the run in progress.
- **Repository settings, changed with the owner's approval on 2026-11-17:**
  - Branch protection on `main` requires `CI result`: not strict, no review requirement, admins not enforced.
  - Auto-merge is allowed. Use the merge-commit method; the history uses merge commits.
  - **Renaming or removing the `CI result` job blocks every PR** until branch protection is updated to match.
- **Screenshot tests do not run in CI.** CI sets `E2E_SKIP_VISUAL=1`, which leaves out `visual.spec.ts` because its baselines are macOS-only (`*-chromium-darwin.png`). Run them locally before merging UI changes.
- **Agent tests ignore shell API keys.** `agent/test/helpers.ts` removes `TAVILY_API_KEY` and the other provider keys, so no `env -u` is needed.
- **Don't run the 4 shards in parallel on one Mac.** CPU contention causes false 30–70 s timeouts. Use CI, or run them one after another with different `E2E_PORT_BASE` values.
- **To make CI faster:** the slowest shard sets the wall time. Refresh `web/e2e/durations.json` from a CI log when shards drift apart; drive app timers with `page.clock` (`advanceClock` in `web/e2e/helpers.ts`) instead of real waits.
