# FEAT-019 · Thesis change review

First release selected 2026-12-02 SGT. Execution task `REVIEWFLOW-001`.

## User outcome

Open a company after earnings and see what changed since the last review, which saved assumptions the evidence touches, and what still needs a judgment. This builds on the thesis tracker and event radar in the process branches and on Kestrel's existing research tools.

## First release

- Begin with an on-demand review of one US equity and one recent filing or earnings release. Use a user-saved prior review as the baseline. Each comparison links to dated source evidence and shows units, currency and reporting period.
- Present the changed figures, the assumptions or invalidation conditions they relate to, and evidence gaps. Compute comparable numeric changes in code. Kestrel can draft the explanation and link evidence to a proposed assumption update.
- Let the user accept, edit or dismiss the draft. Preserve the previous review and the source links. A draft review carries no authority to change a thesis, policy or trade. No automatic monitoring or delivery is in scope.
- Start with a synthetic baseline, a filing fixture and a manual trigger. The integrated flow depends on the thesis tracker landing. The comparison and presentation can be prototyped against a fixture first.

## Use

In Thesis Tracker, expand a written U.S. equity thesis and select **Filing review**. Save
a dated filing as the first baseline. For the next review, enter figures from a filing
or use **Load latest SEC filing**. The loader checks the recent 10-Q or 10-K, including
amendments, and proposes up to four unambiguous, consolidated U.S. GAAP metrics from
that accession. Set `EDGAR_USER_AGENT` or Kestrel's `edgarUserAgent` to a descriptive value
with a contact email to use the loader. Check the returned retrieval date and source
link. The manual form can use an issuer earnings release as well.

Preview shows the previous and current values, dates, and numeric deltas where the
unit, currency and reporting periods are comparable. An optional baseline threshold
checks the current reported value. The owner can edit or discard the draft, or save
it as the new baseline. **Copy Kestrel prompt** prepares the evidence and comparisons
for an optional chat draft. Accepted reviews are stored under `thesis-reviews/` in the
configured private data directory.

[SEC EDGAR API documentation](https://www.sec.gov/search-filings/edgar-application-programming-interfaces)

## Acceptance

- Given a baseline and a compatible new period, the review reproduces the expected numeric deltas and links each one to its inputs. A currency mismatch, incompatible metric, restatement or missing prior period gets an explicit state.
- Reopening the same source and baseline does not duplicate the review. An explicitly saved review becomes the baseline for the next comparison while earlier versions remain inspectable.
- Fixtures cover a trigger met, no material change and insufficient evidence. A filing or model response cannot approve an update.
