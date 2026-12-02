# FEAT-031 · Warren Mode

Selected 2026-12-02 SGT. Execution tasks `WARREN-001` and `WARRENVALUE-001`. The workflow and valuation enhancement are implemented on the local `feat/warren-mode` branch.

## User outcome

For one company, Kestrel writes a Buffett-inspired owner’s review. It explains the
business, judges the durability of its economics, tests management’s stewardship,
and shows whether the price warrants further research. Waiting and declining to
make a judgment are valid outcomes. Credit Buffett and Berkshire’s shareholder
letters in the product copy and memo.

## Research principles

| Principle | What the review needs to show |
|---|---|
| Think like an owner | Who pays, why they keep paying and what drives cash per share over a multi-year horizon. Describe the user’s circle of competence only when the user has supplied it. If the economics remain hard to explain, call out the gap. [1996 letter](https://www.berkshirehathaway.com/letters/1996.html) |
| Look for a durable advantage | Identify the source of pricing power, low costs or another competitive advantage. Cite evidence for its durability and name a credible way it could erode. High historical returns alone cannot establish a moat. [2007 letter](https://www.berkshirehathaway.com/letters/2007ltr.pdf#page=6) |
| Follow cash and capital allocation | Reconcile earnings, noncash items, maintenance investment and required working capital. Examine returns on new investment and how debt, dilution, acquisitions, buybacks or dividends affected owners per share. Judge management’s candor from its actions and disclosures. [1986 letter](https://www.berkshirehathaway.com/letters/1986.html) · [Owner’s Manual](https://www.berkshirehathaway.com/owners.html) |
| Require financial resilience | Check funding needs, debt maturities and a credible downturn. Explain what could permanently impair the business or force it to raise capital. [Owner’s Manual](https://www.berkshirehathaway.com/owners.html) |
| Keep price, value and opportunity cost visible | Show a conservative value range and its assumptions when the evidence supports one. Compare the dated quote against the conservative end of that range. Consider waiting or a suitable alternative using a comparable currency and horizon when available. [1992 letter](https://www.berkshirehathaway.com/letters/1992.html) |

The presentation, first-release universe and research dispositions below are FinSight
design choices. The sources above provide the investing principles.

## First release

1. In Kestrel, type `/warren AAPL` with one explicit US equity ticker. The
   autocomplete describes Warren Mode. Each command runs one versioned
   workflow using the selected API model and current spend and time limits.
2. Verify the instrument and capture a dated quote, SEC filing index,
   financial statements and a recent earnings disclosure. Compare the SEC
   issuer identities across those sources. Run the reverse FCF calculation
   when the profile, quote and valuation inputs are comparable.
3. Pass the same capture to two bounded model stages. The first underwrites
   the business, moat, capital allocation and financial resilience. The
   second challenges that underwriting and supplies an observable condition
   for reconsideration. The model stages receive no tool permissions. Label
   observations, judgments and evidence gaps in the memo.
4. Validate cited evidence keys and numeric support before publishing the
   memo. **Research further**, **Wait**, **Pass** and **Insufficient evidence**
   are research dispositions. Evidence, the workflow version and the memo are
   retained in the chat. Portfolio, policy and decision records stay read-only.

## Intrinsic value and the price to review

- `/warren AAPL` displays a conservative, central and upper USD value per share
  when the cash-flow evidence supports it. Each scenario uses flat nominal
  equity cash flow and a stated required return. The default central hurdle is
  11%, with a two-point spread either side. These are editable FinSight
  assumptions. `--hurdle 12` sets the central assumption to 12%.
- By default, the model uses three consecutive reported fiscal years. It
  deducts reported capital spending and stock compensation from cash from
  operations, which incorporates reported working-capital movements. The
  conservative case uses the smallest result. The central case uses the lower
  of the median and the latest year, and the upper case uses the median. The
  memo labels this estimate as a **reported cash-flow proxy**.
- `--maintenance MIN:MAX --working-capital MIN:MAX --filing SEC_10K_URL`
  supplies reviewed ranges in USD millions for the latest fiscal year.
  Kestrel checks that the document and fiscal year match the captured annual
  facts and that maintenance stays within the captured capex. It estimates
  owner earnings as net income plus reported depreciation and amortization
  less the maintenance and incremental working-capital assumptions. The
  figures supplied with the command remain user assumptions.
- The dollar values discount cash available to equity. The calculation assumes
  zero net borrowing and uses a matching single-class cover-page share count.
  The memo surfaces reliance on sustained cash flows and refinancing. The
  separate reverse FCF calculation remains a price-expectations diagnostic.
  [DCF cash-flow definitions](https://pages.stern.nyu.edu/~adamodar/New_Home_Page/valquestions/valquestions.htm)
- Margin of safety is `1 − quote / conservative value` at a fresh quote.
  `/warren AAPL --margin 25` also shows the price at which the conservative
  estimate would provide the requested 25% buffer, rounded down to cents. If a
  tentative **Research further** verdict misses that buffer or the quote
  exceeds the entire range, the workflow returns **Wait**.

## Acceptance

- A durable business with an expensive implied growth requirement can return
  **Wait**. A deteriorating business can return **Pass**. Missing or conflicting
  evidence yields **Insufficient evidence** or an explicit valuation gap.
- Stale prices withhold the margin-of-safety comparison. Missing USD evidence,
  mismatched issuers or share classes, non-positive cash scenarios and unsupported
  industries withhold the value range. A numeric claim that the referenced evidence
  does not support is withheld. Qualitative judgments need an evidence key and still
  require review.
- The workflow is visible while it runs, can be stopped, and replays in chat.
  Verify on a synthetic server with a deterministic model and compare existing
  Council and ordinary chat behavior.

## Later slices

- Run an equal-evidence evaluation against Balanced and measure source coverage,
  useful counterarguments and appropriate abstention. The synthetic workflow
  verifies execution and output shape. Live model judgment remains unqualified.
- Add **Review as an owner** in FinSight Security Detail and an optional
  owner-reviewed handoff to FEAT-019 after Kestrel verification.
