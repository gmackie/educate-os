// A fake district LTI Platform for the Teacher Studio tests: the tools each class offers, the
// scores waiting for the teacher, and everything asked of it. It can be told to refuse or fail a
// call. Synthetic data only.
import { DistrictApiError, type LtiPlatformClient, type PendingToolScore, type PlatformToolOffer } from "@educateos/api-client";
import type { LtiPlatformAccess } from "../src/tools/ltiPlatform.tsx";

type Code = ConstructorParameters<typeof DistrictApiError>[1]["code"];

/** An error the district answers with. */
export const refusal = (status: number, code: Code, message = "Refused.") => new DistrictApiError(status, { code, message });

/** A tool login URL a launch answers with. */
export const loginUrlFor = (deploymentId: string) => `https://tools.example/lti/login?login_hint=${deploymentId}`;

/** A score a tool sent, waiting for a decision. */
export const pendingScore = (approvalId: string, offeringId: string, studentId: string, scoreGiven: number, overrides: Partial<PendingToolScore> = {}): PendingToolScore => ({
  approvalId,
  digest: `${approvalId}-digest`,
  toolName: "Geometry Lab",
  offeringId,
  lineItem: { id: `pli_${approvalId}`, label: "Triangles practice", scoreMaximum: 10 },
  studentId,
  studentName: "Name the directory has",
  scoreGiven,
  scoreMaximum: 10,
  timestamp: "2026-10-20T14:00:00.000Z",
  queuedAt: "2026-10-20T14:00:05.000Z",
  expiresAt: "2026-11-20T14:00:05.000Z",
  ...overrides,
});

type Failable = "offeringTools" | "startLaunch" | "pendingScores" | "approveScore" | "declineScore";

/** A fake LTI Platform, and what was asked of it. */
export interface FakeLtiPlatform extends LtiPlatformAccess {
  launches: { deploymentId: string; offeringId: string }[];
  opened: string[];
  approved: { approvalId: string; digest: string | undefined }[];
  declined: { approvalId: string; reason: string }[];
  /** Makes `call` fail with `error` from now on, or succeed again with `undefined`. */
  fail: (call: Failable, error: DistrictApiError | Error | undefined) => void;
}

/** The fake, offering `tools` per class, with `scores` waiting. */
export function fakeLtiPlatform(tools: Record<string, PlatformToolOffer[]>, scores: PendingToolScore[] = []): FakeLtiPlatform {
  const waiting = structuredClone(scores);
  const failures = new Map<Failable, DistrictApiError | Error>();
  const check = (call: Failable) => {
    const failure = failures.get(call);
    if (failure !== undefined) throw failure;
  };
  const fake: Omit<FakeLtiPlatform, "client" | "open"> = { launches: [], opened: [], approved: [], declined: [], fail: (call, error) => void (error === undefined ? failures.delete(call) : failures.set(call, error)) };
  const take = (approvalId: string) => {
    const index = waiting.findIndex((score) => score.approvalId === approvalId);
    if (index === -1) throw refusal(404, "not-found", "No such score.");
    waiting.splice(index, 1);
  };
  const client: LtiPlatformClient = {
    async offeringTools(offeringId) {
      check("offeringTools");
      return structuredClone(tools[offeringId] ?? []);
    },
    async startLaunch({ deploymentId, offeringId }) {
      check("startLaunch");
      fake.launches.push({ deploymentId, offeringId });
      return { loginUrl: loginUrlFor(deploymentId) };
    },
    async pendingScores() {
      check("pendingScores");
      return structuredClone(waiting);
    },
    async approveScore(approvalId, digest) {
      check("approveScore");
      take(approvalId);
      fake.approved.push({ approvalId, digest });
      return { status: "applied" };
    },
    async declineScore(approvalId, reason) {
      check("declineScore");
      take(approvalId);
      fake.declined.push({ approvalId, reason });
      return { status: "declined" };
    },
  };
  return { ...fake, client, open: (url) => void fake.opened.push(url) };
}
