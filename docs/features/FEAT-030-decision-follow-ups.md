# FEAT-030 · Decision follow-ups

First release selected 2026-12-02 SGT. Execution task `REVIEWFLOW-001`.

## User outcome

Revisit a recorded investment decision and see the original rationale, the evidence the owner planned to check, and what the owner concluded at review. The FEAT-017 decision log view supplies the original decision and its recorded execution status. The same workflow can follow a decision to wait or take no action.

## First release

- Open a recorded decision by its stable ID. Create an optional follow-up with a review date and one or two checks entered by the owner. Show due and completed follow-ups in the decision log view.
- On review, show the original decision date and rationale next to the planned checks. Let the owner record dated evidence and mark each check Supported, Contradicted, or Insufficient evidence. Record the review when the owner saves it.
- Keep follow-ups in the configured private data directory. Use a separate record keyed by decision ID and keep the source decision log read-only. Display execution only as recorded in the source log. Start with manual evidence entry and in-app due dates.

## Use

In Decision Log, expand an entry with a recorded decision and select **Plan follow-up**.
Enter the review date and one or two checks. A due follow-up appears alongside the
decision. Select **Review follow-up** to record dated evidence and an outcome for each
planned check. **Complete follow-up** saves the review and keeps its evidence readable.

Follow-ups are stored in `decision-followups/` under the configured private data
directory. If the original decision becomes unavailable or its ID is duplicated, find
its follow-up under **Follow-ups with unavailable decisions**. The saved record
includes the decision wording at the time the follow-up was planned.

## Acceptance

- A saved review date, planned checks, and reviewed outcomes survive reload and remain attached to the correct decision after the decision log is reordered. A missing source decision is shown as unavailable and leaves its follow-up readable.
- Synthetic fixtures cover a confirmed execution and a decision to take no action. Both use the same review flow and retain the execution wording from the original log. Saving a follow-up leaves the original decision and ledger intact.
- Fixtures cover due dates and each review outcome, including insufficient evidence. Closing a follow-up requires the owner's explicit save.
