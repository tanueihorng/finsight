# Frontend migration: complete

The migration in [PLAN.md](PLAN.md) is finished. Phases 0 to 6 are merged into `main`; Phase 6 (server, `lib/` and tests to TypeScript ESM on Node 24) merged in `e63e50f` on 2026-10-26. Per-card status and evidence are in `PLAN.md` §7, the audit in `AUDIT-PHASE0-5.md`, and the rollback baseline is the tag `mig-lkg-phase6`.

There is no open migration work. For current repo state use `git log`, `gh pr list` and `CHANGELOG.md`; for working rules see [../HANDOFF.md](../HANDOFF.md).
