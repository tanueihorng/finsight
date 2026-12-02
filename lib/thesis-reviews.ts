import * as theses from './theses.ts';
import { object, records, requiredText, reviewToday } from './review-records.ts';
import { isCalendarDate } from '../shared/lookthrough.ts';
import { PERIODS, UNITS } from '../shared/thesis-reviews.ts';
import type { MetricComparison, ReviewEvidence, ReviewMetric, ReviewPeriod, ReviewUnit, SavedThesisReview, ThesisReviewDraft, ThesisReviewHistory } from '../shared/thesis-reviews.ts';

export function reviewSymbol(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Choose a U.S. equity with a written thesis.');
  const symbol = value.trim().toUpperCase();
  if (!/^[A-Z]{1,6}(?:-[A-Z])?$/.test(symbol) || !theses.get(symbol)) throw new Error('Choose a U.S. equity with a written thesis.');
  return symbol;
}

function finite(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER) throw new Error(`${label} must be a finite number in full units.`);
  return value;
}

function metric(value: unknown, filed: string): ReviewMetric {
  const v = object(value);
  const name = requiredText(v.name, 'Metric name', 100);
  const unit = v.unit as ReviewUnit, period = v.period as ReviewPeriod;
  if (!UNITS.includes(unit) || !PERIODS.includes(period)) throw new Error('Choose a unit and period type for each metric.');
  const currency = unit.startsWith('Currency') ? String(v.currency ?? '').trim().toUpperCase() : '';
  if (unit.startsWith('Currency') && !/^[A-Z]{3}$/.test(currency)) throw new Error('Enter the three-letter reporting currency.');
  const end = v.end;
  if (!isCalendarDate(end) || end > filed) throw new Error('Enter a valid period end on or before the filing date.');
  const start = period === 'Point in time' ? '' : v.start;
  if (start !== '' && (!isCalendarDate(start) || start > end)) throw new Error('Enter a valid period start.');
  const assumption = typeof v.assumption === 'string' && !v.assumption.trim() ? '' : requiredText(v.assumption, 'Assumption', 500);
  let trigger: ReviewMetric['trigger'] = null;
  if (v.trigger !== null && v.trigger !== undefined) {
    const t = object(v.trigger);
    if ((t.op !== '<=' && t.op !== '>=') || !assumption) throw new Error('A threshold requires an assumption and direction.');
    trigger = { op: t.op, value: finite(t.value, 'Threshold') };
  }
  const concept = typeof v.concept === 'string' && /^[A-Za-z][A-Za-z0-9]{1,119}$/.test(v.concept) ? v.concept : undefined;
  return { name, concept, value: finite(v.value, 'Metric value'), unit, currency, start, end, period, assumption, trigger };
}

function source(value: unknown, today = reviewToday()): ReviewEvidence {
  const v = object(value);
  const url = new URL(requiredText(v.url, 'Filing link', 2000));
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Use a public HTTPS link to the filing or issuer release.');
  url.hash = '';
  const filed = v.filed;
  if (!isCalendarDate(filed) || filed > today) throw new Error('Enter a valid filing date up to today.');
  if (!Array.isArray(v.metrics) || v.metrics.length > 6) throw new Error('Enter up to six metrics for the source.');
  const metrics = v.metrics.map((m) => metric(m, filed));
  if (new Set(metrics.map((m) => m.name.toLowerCase())).size !== metrics.length) throw new Error('Each metric name must be unique.');
  const retrievedAt = typeof v.retrievedAt === 'string' && Number.isFinite(Date.parse(v.retrievedAt)) && new Date(v.retrievedAt).toISOString() === v.retrievedAt ? v.retrievedAt : undefined;
  return { url: url.href, retrievedAt, title: requiredText(v.title, 'Filing title', 250), filed, restatement: v.restatement === true, metrics };
}

const days = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 86_400_000;
export function compareEvidence(baseline: ReviewEvidence, current: ReviewEvidence): MetricComparison[] {
  const prior = new Map(baseline.metrics.map((m) => [m.name.toLowerCase(), m]));
  const next = new Map(current.metrics.map((m) => [m.name.toLowerCase(), m]));
  return [...new Set([...prior.keys(), ...next.keys()])].map((key) => {
    const a = prior.get(key), b = next.get(key);
    const base = { name: (a ?? b)!.name, baseline: a ?? null, current: b ?? null };
    const gap = (reason: string): MetricComparison => ({ ...base, delta: null, status: 'Insufficient evidence', reason });
    if (!a || !b) return gap(a ? 'Metric missing from this filing.' : 'Metric missing from the saved baseline.');
    if (current.restatement || (a.end === b.end && a.start === b.start && a.value !== b.value)) return gap('Restatement or revised prior period. Establish a corrected baseline before comparing.');
    if (a.currency !== b.currency) return gap('Reporting currencies differ.');
    if (a.unit !== b.unit || a.period !== b.period) return gap('Units or period types differ.');
    if (a.concept && b.concept && a.concept !== b.concept) return gap('The standardized filing concepts differ.');
    if (a.period !== 'Point in time' && (!a.start || !b.start)) return gap('A comparable period start is missing.');
    if (b.end <= a.end || (a.start && b.start && Math.abs(days(a.start, a.end) - days(b.start, b.end)) > 8)) {
      return gap('The current period is earlier, repeated, or a different length.');
    }
    // Display at most 12 significant digits when IEEE subtraction exposes noise.
    const difference = b.value - a.value;
    const delta = Number.isSafeInteger(a.value) && Number.isSafeInteger(b.value) ? difference : Number(difference.toPrecision(12));
    if (!a.trigger) return { ...base, delta, status: delta === 0 ? 'No change' : 'Changed', reason: 'No threshold recorded in the baseline.' };
    const crossed = a.trigger.op === '<=' ? b.value <= a.trigger.value : b.value >= a.trigger.value;
    return { ...base, delta, status: crossed ? 'Trigger met' : 'No trigger crossed',
      reason: `Baseline threshold ${a.trigger.op} ${a.trigger.value}.` };
  });
}

const record = (symbol: string) => records('thesis-reviews', symbol + '.json');

export function history(symbol: string): ThesisReviewHistory {
  const raw = record(symbol).read();
  if (raw === undefined) return { symbol, reviews: [] };
  const stored = object(raw);
  if (stored.symbol !== symbol || !Array.isArray(stored.reviews)) throw new Error('Saved thesis reviews are unreadable.');
  const reviews: SavedThesisReview[] = [];
  for (const [i, value] of stored.reviews.entries()) {
    const v = object(value);
    if (typeof v.savedAt !== 'string' || !Number.isFinite(Date.parse(v.savedAt)) || v.id !== i + 1 || typeof v.note !== 'string') {
      throw new Error('Saved thesis review is invalid.');
    }
    const evidence = source(v);
    const baseline = reviews.at(-1);
    reviews.push({ ...evidence, id: v.id, savedAt: v.savedAt, note: v.note, comparison: baseline ? compareEvidence(baseline, evidence) : [] });
  }
  return { symbol, reviews };
}

function prepare(symbol: string, input: unknown) {
  const v = object(input), stored = history(symbol), baseline = stored.reviews.at(-1);
  const evidence = source(v.evidence);
  const baselineId = baseline?.id ?? null;
  if (baselineId !== v.baselineId) throw new Error('The saved baseline changed. Reopen the review before continuing.');
  const seen = stored.reviews.some((r) => r.url === evidence.url && r.filed === evidence.filed);
  if (seen) throw new Error('This filing is already in the saved review history.');
  if (baseline && evidence.filed < baseline.filed) throw new Error('Choose evidence filed on or after the saved baseline.');
  if (!baseline && !evidence.metrics.length) throw new Error('The first baseline needs at least one metric.');
  const draft: ThesisReviewDraft = { evidence, baselineId, comparison: baseline ? compareEvidence(baseline, evidence) : [] };
  return { stored, draft, note: v.note === undefined || v.note === '' ? '' : requiredText(v.note, 'Review note', 2000) };
}

export function previewReview(symbol: string, input: unknown): ThesisReviewDraft {
  return prepare(symbol, input).draft;
}
export function saveReview(symbol: string, input: unknown, now = new Date()): ThesisReviewHistory {
  const { stored, draft, note } = prepare(symbol, input);
  const saved: SavedThesisReview = { ...draft.evidence, id: stored.reviews.length + 1, savedAt: now.toISOString(), note, comparison: draft.comparison };
  stored.reviews.push(saved);
  // Comparisons are always derived from the retained evidence.
  record(symbol).write({ symbol, reviews: stored.reviews.map(({ comparison: _, ...review }) => review) });
  return stored;
}
