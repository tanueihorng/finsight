export const PERIODS = ['Quarter', 'Year to date', 'Fiscal year', 'Point in time'] as const;
export const UNITS = ['Currency', 'Currency/share', 'Count', 'Percent'] as const;
export type ReviewPeriod = typeof PERIODS[number];
export type ReviewUnit = typeof UNITS[number];
export interface ReviewMetric {
  name: string;
  value: number;
  unit: ReviewUnit;
  currency: string;
  start: string;
  end: string;
  period: ReviewPeriod;
  assumption: string;
  concept?: string;
  trigger: { op: '<=' | '>='; value: number } | null;
}
export interface ReviewEvidence {
  url: string;
  title: string;
  filed: string;
  restatement: boolean;
  retrievedAt?: string;
  metrics: ReviewMetric[];
}
export interface SavedThesisReview extends ReviewEvidence {
  id: number;
  savedAt: string;
  note: string;
  comparison: MetricComparison[];
}
export interface MetricComparison {
  name: string;
  baseline: ReviewMetric | null;
  current: ReviewMetric | null;
  delta: number | null;
  status: 'Trigger met' | 'No trigger crossed' | 'Changed' | 'No change' | 'Insufficient evidence';
  reason: string;
}
export interface ThesisReviewHistory { symbol: string; reviews: SavedThesisReview[] }
export interface ThesisReviewDraft { evidence: ReviewEvidence; comparison: MetricComparison[]; baselineId: number | null }
export interface FilingEvidence {
  title: string;
  url: string;
  filed: string;
  restatement: boolean;
  retrievedAt: string;
  metrics: ReviewMetric[];
  notes: string[];
}
