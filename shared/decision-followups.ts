export const OUTCOMES = ['Supported', 'Contradicted', 'Insufficient evidence'] as const;
export type Outcome = typeof OUTCOMES[number];
export interface ReviewedCheck {
  outcome: Outcome;
  evidenceDate: string;
  evidence: string;
}
export interface DecisionFollowup {
  id: string;
  decision: { title: string; date: string; rationale: string; execution: string | null };
  reviewDate: string;
  checks: string[];
  review: { savedAt: string; checks: ReviewedCheck[] } | null;
  revision: number;
}
export interface DecisionFollowups {
  today: string;
  entries: DecisionFollowup[];
  issues: string[];
}
