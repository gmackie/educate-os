import type { CompetencyAttainment, RosterEntry } from "../types.ts";

/** What each attainment status is called, and the badge it wears. */
export const STATUS_TEXT = {
  suggested: { label: "Suggested", variant: "warning" },
  approved: { label: "Approved", variant: "success" },
  withdrawn: { label: "Withdrawn", variant: "neutral" },
} as const satisfies Record<CompetencyAttainment["status"], { label: string; variant: string }>;

/** A competency's short name: its framework and code, such as "CCSS-ELA W.9-10.1". */
export const competencyLabel = (competency: CompetencyAttainment["competency"]): string =>
  `${competency.frameworkKey.toUpperCase()} ${competency.code}`;

/**
 * Who recorded an attainment, in a teacher's words. Anything that came through an AI agent or MCP
 * tool says so first, whoever it acted for, because that is what decides whether it can be trusted
 * without a look.
 */
export const proposerText = (attainment: CompetencyAttainment, me: string, roster: readonly RosterEntry[]): string => {
  const { by, channel } = attainment.proposed;
  if (channel === "agent" || channel === "mcp-tool") return "An AI agent";
  if (by === me) return "You";
  const name = roster.find((entry) => entry.enrollment.principalId === by)?.displayName;
  return name === undefined ? "Another staff member" : `${name} (co-teacher)`;
};
