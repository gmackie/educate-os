// The signed-in side of the district's LTI Platform (SCHO-179, IF-10): the outside tools a class
// offers, starting a launch into one, and the scores tools send back for a teacher to approve or
// decline.
//
// These routes are not in the district app's route table: the district Worker serves them at
// `/api/lti/*` beside it (packages/educateos-district-worker/src/lti-platform*.ts), so their shapes
// are written down here, as the Worker answers them. A district that runs no LTI Platform answers
// every one with 404.
import { z } from "zod";
import { EducateOsErrorBody } from "@educateos/contracts";
import { DistrictApiError, type DistrictApiClientOptions } from "./client.ts";
import { codeForStatus } from "./status.ts";

/** An outside tool deployed to a class, as the people enrolled in it see it. */
export const PlatformToolOffer = z.object({
  /** The deployment to launch through. */
  deploymentId: z.string().min(1),
  toolId: z.string().min(1),
  /** The tool's name, as the district registered it. */
  name: z.string(),
});
/** An outside tool deployed to a class. */
export type PlatformToolOffer = z.infer<typeof PlatformToolOffer>;

/** What starting a launch asks for. */
export interface PlatformLaunchRequest {
  deploymentId: string;
  offeringId: string;
  /** The resource link to open, where the launch is into one rather than the tool's own start. */
  resourceLinkId?: string;
}

/** A started launch: where the browser goes next, and when the launch lapses unused. */
export const StartedPlatformLaunch = z.object({
  /** The tool's login initiation URL, for a top-level navigation. */
  loginUrl: z.url({ protocol: /^https?$/ }),
  expiresAt: z.iso.datetime({ offset: true }).optional(),
});
/** A started launch. */
export type StartedPlatformLaunch = z.infer<typeof StartedPlatformLaunch>;

/** A score an outside tool sent for a student, waiting for a teacher's decision. */
export const PendingToolScore = z.object({
  /** Pass to approve or decline it. */
  approvalId: z.string().min(1),
  /** What the teacher reviewed: passed back with an approval so only this score is applied. */
  digest: z.string().optional(),
  toolName: z.string(),
  offeringId: z.string().min(1),
  lineItem: z.object({ id: z.string(), label: z.string(), scoreMaximum: z.number() }),
  /** The student's EducateOS principal, never the tool's own subject for them. */
  studentId: z.string().min(1),
  studentName: z.string().optional(),
  scoreGiven: z.number(),
  scoreMaximum: z.number(),
  comment: z.string().optional(),
  /** When the tool says the score was given. */
  timestamp: z.iso.datetime({ offset: true }),
  /** When the district received it. */
  queuedAt: z.iso.datetime({ offset: true }),
  expiresAt: z.iso.datetime({ offset: true }),
});
/** A score waiting for a teacher's decision. */
export type PendingToolScore = z.infer<typeof PendingToolScore>;

const ToolOffers = z.array(PlatformToolOffer);
const PendingScores = z.object({ scores: z.array(PendingToolScore) });
const Approved = z.object({ status: z.enum(["applied", "already-applied"]) });
const Declined = z.object({ status: z.literal("declined") });

/** An identifier as one path segment. */
const segment = (id: string) => encodeURIComponent(id);

/** The signed-in LTI Platform calls. Each rejects with a {@link DistrictApiError}. */
export interface LtiPlatformClient {
  /** The tools deployed to `offeringId`, for someone actively enrolled in it. */
  offeringTools(offeringId: string): Promise<PlatformToolOffer[]>;
  /**
   * Starts a launch. The district binds it to this browser with a cookie, so the browser itself
   * must then navigate, top-level, to the answer's `loginUrl`.
   */
  startLaunch(request: PlatformLaunchRequest): Promise<StartedPlatformLaunch>;
  /** The scores waiting for the caller's decision, in every class they may decide them in, oldest first. */
  pendingScores(): Promise<PendingToolScore[]>;
  /** Approves a waiting score as reviewed (`digest`), recording it as the tool's result. */
  approveScore(approvalId: string, digest: string | undefined): Promise<{ status: "applied" | "already-applied" }>;
  /** Declines a waiting score with a reason of 1 to 500 characters; it is never recorded. */
  declineScore(approvalId: string, reason: string): Promise<{ status: "declined" }>;
}

/** Creates the LTI Platform client for the district at `options.baseUrl`, signed in as `options` says. */
export function createLtiPlatformClient(options: DistrictApiClientOptions): LtiPlatformClient {
  const send = options.fetch ?? ((request: Request) => fetch(request));

  const request = async <T>(method: "GET" | "POST", path: string, schema: z.ZodType<T>, body?: unknown): Promise<T> => {
    const headers = new Headers({ accept: "application/json" });
    const token = typeof options.token === "function" ? await options.token() : options.token;
    if (token !== undefined) headers.set("authorization", `Bearer ${token}`);
    // Every POST says it is JSON, bodiless ones too: the Worker refuses any other, as a cross-site form could send it.
    if (method === "POST") headers.set("content-type", "application/json");
    // Not following redirects: on a district host the only one is Access sending an ended session
    // to its login page, which is a sign-in to report, not an answer to parse.
    const response = await send(new Request(new URL(path, options.baseUrl), {
      method,
      headers,
      redirect: "manual",
      // Same-origin credentials, so the launch's binding cookie is stored for the tool's way back.
      credentials: "same-origin",
      ...(method === "POST" ? { body: JSON.stringify(body ?? {}) } : {}),
    }));
    const answer: unknown = await response.json().catch(() => undefined);
    const correlationId = response.headers.get("x-correlation-id")?.slice(0, 128);
    const correlation = correlationId === undefined || correlationId === "" ? {} : { correlationId };
    if (!response.ok) {
      const error = EducateOsErrorBody.safeParse(answer);
      throw new DistrictApiError(response.status, error.success
        ? error.data
        : { code: codeForStatus(response.status), message: `The district answered ${response.status}.`, ...correlation });
    }
    const parsed = schema.safeParse(answer);
    if (!parsed.success) {
      throw new DistrictApiError(response.status, { code: "unavailable", message: `The district's LTI answer to ${method} ${path} did not match its contract.`, ...correlation });
    }
    return parsed.data;
  };

  return {
    offeringTools: (offeringId) => request("GET", `/api/lti/offerings/${segment(offeringId)}/platform-tools`, ToolOffers),
    startLaunch: ({ deploymentId, offeringId, resourceLinkId }) =>
      request("POST", "/api/lti/platform-launches", StartedPlatformLaunch, { deploymentId, offeringId, ...(resourceLinkId === undefined ? {} : { resourceLinkId }) }),
    pendingScores: async () => (await request("GET", "/api/lti/platform-scores", PendingScores)).scores,
    approveScore: (approvalId, digest) => request("POST", `/api/lti/platform-scores/${segment(approvalId)}/approve`, Approved, digest === undefined ? {} : { digest }),
    declineScore: (approvalId, reason) => request("POST", `/api/lti/platform-scores/${segment(approvalId)}/decline`, Declined, { reason }),
  };
}
