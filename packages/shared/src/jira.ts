/** Where a Jira ticket stands, in the four states Roboto moves it between. */
export const JIRA_STATES = ["todo", "in_progress", "done", "blocked"] as const;
export type JiraState = (typeof JIRA_STATES)[number];

/** The part of a Jira issue Roboto reads. */
export interface JiraIssue {
  key: string;
  summary: string;
  description: string;
  labels: string[];
  status: JiraState;
}
