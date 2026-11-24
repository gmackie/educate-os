// A fake district LTI Platform for the Learning Home tests: the tools each class offers, the
// launches started, and where the browser was sent. It can be told to refuse or fail a call.
// Synthetic data only.
import { DistrictApiError, type LtiPlatformClient, type PlatformToolOffer } from "@educateos/api-client";
import type { LtiPlatformAccess } from "../src/tools/ltiPlatform.tsx";

/** A tool login URL a launch answers with. */
export const loginUrlFor = (deploymentId: string) => `https://tools.example/lti/login?login_hint=${deploymentId}`;

/** A fake LTI Platform, and what was asked of it. */
export interface FakeLtiPlatform extends LtiPlatformAccess {
  /** The launches started, in order. */
  launches: { deploymentId: string; offeringId: string }[];
  /** The URLs the browser was sent to, in order. */
  opened: string[];
  /** How many times each class's tools were listed. */
  listed: () => number;
}

/** An error the district answers with. */
export const refusal = (status: number, code: ConstructorParameters<typeof DistrictApiError>[1]["code"], message = "Refused.") =>
  new DistrictApiError(status, { code, message });

/**
 * The fake, offering `tools` per class. `list` and `launch` replace those answers with a failure
 * when given one.
 */
export function fakeLtiPlatform(tools: Record<string, PlatformToolOffer[]>, failures: { list?: DistrictApiError | Error; launch?: DistrictApiError | Error } = {}): FakeLtiPlatform {
  const launches: FakeLtiPlatform["launches"] = [];
  const opened: string[] = [];
  let listed = 0;
  const client: LtiPlatformClient = {
    async offeringTools(offeringId) {
      listed += 1;
      if (failures.list !== undefined) throw failures.list;
      return structuredClone(tools[offeringId] ?? []);
    },
    async startLaunch({ deploymentId, offeringId }) {
      if (failures.launch !== undefined) throw failures.launch;
      launches.push({ deploymentId, offeringId });
      return { loginUrl: loginUrlFor(deploymentId) };
    },
    pendingScores: async () => [],
    approveScore: async () => ({ status: "applied" }),
    declineScore: async () => ({ status: "declined" }),
  };
  return { client, open: (url) => void opened.push(url), launches, opened, listed: () => listed };
}
