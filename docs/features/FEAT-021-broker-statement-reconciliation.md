# FEAT-021 · Broker statement reconciliation

First release selected 2026-12-02 SGT. Execution task `REVIEWFLOW-001`.

## Outcome

Upload an IBKR activity statement and see whether FinSight agrees with it. The existing IBKR import preview identifies new and duplicate fills. Reconciliation compares closing balances and shows differences even when there are no new fills.

## First release

- Reuse the existing local statement parser where possible. Compare one explicitly selected account with an IBKR statement at a matching cutoff. Support closing quantities and cash balances by currency first.
- Show the broker figure, the FinSight figure, the difference and relevant evidence for each row. Label unavailable data, unsupported instruments and mismatched cutoffs.
- Show a report without importing or repairing entries. Any future correction workflow should use the existing ledger or import flow.

## Use

In REAL, choose **Import → Reconcile IBKR statement**. Export the English Activity
Statement CSV for one individual IBKR account, including Open Positions, Financial
Instrument Information and Cash Report. Choose the corresponding FinSight account and
confirm the date represented by its current balances. FinSight reads the closing
date from the statement period and requires it to match the confirmed date. Later
dated FinSight activity makes the comparison unavailable. FinSight cash is maintained
as a current balance, so independently reconstructing historical cash is outside this
release.

The difference column is FinSight less IBKR, in shares or native cash units. Source
line numbers point to position summaries and native-currency Ending Cash totals. Missing or ambiguous exchange identities and
unsupported instruments make coverage partial. Share differences use a tolerance of
0.00000001 shares, and cash differences use 0.005 native units. The uploaded statement
is processed in memory.

[Running an IBKR Activity Statement](https://www.ibkrguides.com/brokerportal/performanceandstatements/runstatement.htm)
· [Open Positions](https://www.ibkrguides.com/reportingreference/reportguide/openpositions_default.htm)
· [Cash Report](https://www.ibkrguides.com/reportingreference/reportguide/cashreport.htm)

## Acceptance

- Synthetic fixtures cover a fully matching account, a missing position, a wrong quantity, a cash mismatch and a cutoff that cannot be reconstructed. The last case returns an explicit unavailable status.
- Cash compares by native currency and symbols keep exchange identity. Repeated comparisons are stable and leave the original statement and local ledger untouched.
