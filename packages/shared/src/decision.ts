/** What an owner's answer does. H1: Roboto offers choices instead of only printing a reason. */
export const DECISION_ACTIONS = [
  "show_scope_patch",
  "skip",
  "reword",
  "retry_with_feedback",
  "raise_cap",
  "wait_utc",
  "retry_after_signin",
  "other",
] as const;
export type DecisionAction = (typeof DECISION_ACTIONS)[number];

export const DECISION_STATUSES = ["open", "answered", "expired"] as const;
export type DecisionStatus = (typeof DECISION_STATUSES)[number];

export interface DecisionOption {
  /** What the owner types to pick it: "1", "2", ... */
  key: string;
  label: string;
  action: DecisionAction;
}

/** A question for the owner, stored as `.roboto/decisions/<id>.json`. */
export interface Decision {
  id: string;
  /** The task the question is about; absent when the stop names none. */
  task?: string;
  question: string;
  options: DecisionOption[];
  allowOther: true;
  status: DecisionStatus;
  /** ISO time the request was made. */
  createdAt: string;
}
