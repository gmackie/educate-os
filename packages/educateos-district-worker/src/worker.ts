import type { AccountOwnerTicket } from "./account-owner.ts";
import type { GadgetAssessmentResponse } from "@educateos/district-app";
// The EducateOS district Worker (SCHO-171): the district application (`@educateos/district-app`)
// deployed over Durable Object storage. It serves the district's `/api` surface, and two service
// entrypoints for the Workers that take a `EDUCATEOS_DISTRICT` binding:
//
// - `DistrictGuardDirectory`, the AI call guard's read model (`GuardDirectoryPort` in
//   `@educateos/ai-guard`, SCHO-132/SCHO-147). Given to the guard alone, never on `/api`.
// - `DistrictSchoolTools`, the EducateOS gatekeeper's `SchoolToolService` (SCHO-57).
// - `DistrictWorkshopCapabilityPolicy`, Workshop's backend-only mint policy (SCHO-299).
//
// `DistrictPrincipalResolver`, the Workshop backend's `PRINCIPAL_RESOLVER` (SCHO-259), which says
// who a sign-in the backend has already verified is;
//
// and `DistrictApi`, the `/api` surface as a service, which is what the release binds to the
// backend (`EDUCATEOS_DISTRICT_API`). It carries no authority of its own: every request must bring
// an Access assertion the district verifies itself.
//
// Every call reaches the district's one `DistrictObject` through `ctx.exports`, named by the
// district ID in `DISTRICT_CONFIG`. README.md explains the design and the deployment. Like
// district-object.ts, this module is checked by running it (ADR-0009, see tsconfig.json).
import type { WorkshopCapabilityPolicy, WorkshopCapabilityDescriptor, WorkshopCapabilityDecision } from "@gadgets/workshop-shared/capability-policy";
import { WorkerEntrypoint } from "cloudflare:workers";
import { skipRpcValidation, validateRpc } from "capnweb-validate";
import type { DistrictDirectorySnapshot, VerifiedPrincipal } from "@educateos/contracts";
import type { AdmittedSubjectRequest, GuardDirectory, GuardSubject, GuardSubjectRequest } from "@educateos/district-app/guard-directory";
import type { DistrictResponse, SchoolToolService } from "@educateos/gatekeeper";
import type { SchoolToolListing, SchoolToolOutcome, ToolDecisionOutcome } from "@educateos/policy";
import { configuredDistrictId, MCP_PATHS } from "./district.ts";
import { readDistrictWorkerConfig } from "./config.ts";
import { browserSessionToken, isBrowserAuthPath } from "./browser-auth.ts";
import { ACCESS_ASSERTION_HEADER } from "./access.ts";
import { SCHOOL_MANIFEST_PATH, serveSchoolManifest } from "./school-manifest.ts";
import { aiDisabledResponse, isAiPath } from "./ai-disabled.ts";
import { inJurisdiction, readDataJurisdiction } from "./jurisdiction.ts";
import { CLR_PATHS } from "./clr.ts";

/** The pairing relay's page for a phone with no computer nearby (SCHO-261), behind Access like the LMS. */
const CONNECT_PHONE_PATH = "/connect-phone";

export { DistrictObject } from "./district-object.ts";

/** The district's object, in the district's data jurisdiction when it has one (ADR-0015). */
function districtObject(env: Cloudflare.Env, exports: Cloudflare.Exports) {
  return inJurisdiction(exports.DistrictObject, readDataJurisdiction(env.DATA_JURISDICTION))
    .getByName(configuredDistrictId(env.DISTRICT_CONFIG));
}

/** Backend-only WORKSHOP_CAPABILITY_POLICY target; never expose this binding to gadgets. */
@validateRpc()
export class DistrictWorkshopCapabilityPolicy extends WorkerEntrypoint<Cloudflare.Env> implements WorkshopCapabilityPolicy {
  /** Resolves current district facts before authorizing a capability mint. */
  async authorizeCapability(request: WorkshopCapabilityDescriptor): Promise<WorkshopCapabilityDecision> {
    return districtObject(this.env, this.ctx.exports).authorizeCapability(request);
  }
}


/** Private roster decision for the district-bound xAPI receiver. */
@validateRpc()
export class DistrictXapiRoster extends WorkerEntrypoint<Cloudflare.Env> {
  /** Rechecks active district membership for each statement write and teacher query. */
  async authorizeEvent(request: { student: string; classId: string | null; teacher?: string }): Promise<boolean> {
    const directory = await districtObject(this.env, this.ctx.exports).ledgerDirectory();
    const activePrincipal = (id: string, kind: "student" | "staff") => directory.principals.some(
      p => p.id === id && p.districtId === directory.district.id && p.kind === kind && p.status === "active",
    );
    if (!activePrincipal(request.student, "student")) return false;
    if (request.classId === null) return request.teacher === undefined;
    const offering = directory.offerings.find(o => o.id === request.classId && o.districtId === directory.district.id);
    if (!offering || offering.archivedAt || !directory.terms.some(t => t.id === offering.termId && t.state === "active")) return false;
    const members = directory.enrollments.filter(e =>
      e.offeringId === request.classId && e.districtId === directory.district.id && e.status === "active",
    );
    if (!members.some(e => e.principalId === request.student && e.role === "student")) return false;
    if (request.teacher === undefined) return true;
    return activePrincipal(request.teacher, "staff") && members.some(e =>
      e.principalId === request.teacher && (e.role === "teacher" || e.role === "co-teacher"),
    );
  }
}

/** The `EDUCATEOS_DISTRICT` entrypoint for the AI call guard: the district's guard read model. */
@validateRpc()
export class DistrictGuardDirectory extends WorkerEntrypoint<Cloudflare.Env> implements GuardDirectory {
  /** What the district says about a Workshop user, or `null`. */
  async guardSubject(request: GuardSubjectRequest): Promise<GuardSubject | null> {
    return districtObject(this.env, this.ctx.exports).guardSubject(request);
  }

  /** What the district says now about an admitted call's principal, or `null`. */
  async admittedSubject(request: AdmittedSubjectRequest): Promise<GuardSubject | null> {
    return districtObject(this.env, this.ctx.exports).admittedSubject(request);
  }

  /** The profile-free directory the guard's ledger resolves funding against. */
  async ledgerDirectory(): Promise<DistrictDirectorySnapshot> {
    return districtObject(this.env, this.ctx.exports).ledgerDirectory();
  }
}

/** The `EDUCATEOS_DISTRICT` entrypoint for the EducateOS gatekeeper: the district's school tools. */
@validateRpc()
export class DistrictSchoolTools extends WorkerEntrypoint<Cloudflare.Env> implements SchoolToolService {
  /**
   * The principal a browser request is signed in as, by the district's Access sign-in, or `null`.
   * Not validated: a Request is not a type capnweb-validate describes, and the district verifies
   * it from scratch.
   */
  @skipRpcValidation()
  async authenticate(request: Request): Promise<VerifiedPrincipal | null> {
    return districtObject(this.env, this.ctx.exports).authenticate(request);
  }

  /** Reads only the connected student's configured assessment and own submissions. */
  async gadgetAssessmentRead(principal: VerifiedPrincipal, assignmentId: string): Promise<GadgetAssessmentResponse> {
    return districtObject(this.env, this.ctx.exports).gadgetAssessmentRead(principal, assignmentId);
  }

  /** Applies a queued evidence submission after rechecking current ownership and policy. */
  async gadgetAssessmentSubmit(principal: VerifiedPrincipal, assignmentId: string, request: unknown): Promise<GadgetAssessmentResponse> {
    return districtObject(this.env, this.ctx.exports).gadgetAssessmentSubmit(principal, assignmentId, request);
  }

  /** Stores approved Workshop source through immutable district artifacts and assessment. */
  async gadgetAssessmentSubmitCheckpoint(principal: VerifiedPrincipal, assignmentId: string, request: unknown): Promise<GadgetAssessmentResponse> {
    return districtObject(this.env, this.ctx.exports).gadgetAssessmentSubmitCheckpoint(principal, assignmentId, request);
  }

  /** The district's school tools. */
  async listTools(): Promise<SchoolToolListing[]> {
    return districtObject(this.env, this.ctx.exports).listTools();
  }

  /** Whom a new School account acts as: the principal a live owner ticket names, consumed, or `null`. */
  async redeemAccountOwnerTicket(ticket: string, vendorId: string): Promise<VerifiedPrincipal | null> {
    return districtObject(this.env, this.ctx.exports).redeemAccountOwnerTicket(ticket, vendorId);
  }

  /** Runs one tool call for `subject` as an agent's: reads answer at once, writes are queued. */
  async callTool(subject: VerifiedPrincipal, name: string, args: unknown): Promise<SchoolToolOutcome> {
    return districtObject(this.env, this.ctx.exports).callTool(subject, name, args);
  }

  /** Approves a queued change as `approver`'s own decision, only as reviewed when given its `digest`. */
  async approveChange(approver: VerifiedPrincipal, approvalId: string, options?: { digest?: string }): Promise<ToolDecisionOutcome> {
    return districtObject(this.env, this.ctx.exports).approveChange(approver, approvalId, options);
  }

  /** Declines a queued change as `decider`'s own decision, with a reason the requester sees. */
  async declineChange(decider: VerifiedPrincipal, approvalId: string, reason: string): Promise<ToolDecisionOutcome> {
    return districtObject(this.env, this.ctx.exports).declineChange(decider, approvalId, reason);
  }

  /**
   * Serves one `/api` request as `principal`'s own, for the EducateOS connector's school pages
   * (SCHO-218). Not validated, for the same reason as `authenticate`; the district application
   * parses the principal itself and refuses anyone who is not an active principal of this district.
   */
  @skipRpcValidation()
  async serveAs(principal: VerifiedPrincipal, request: Request): Promise<DistrictResponse> {
    return districtObject(this.env, this.ctx.exports).serveAs(principal, request);
  }
}

/** A verified Access sign-in, as the Workshop's principal resolver seam passes it. */
interface WorkshopAccessSignIn {
  issuer: string;
  subject: string;
  email?: string;
}

/** One existing email-keyed Workshop user. */
interface WorkshopEmailKeyedUser {
  email: string;
  workshopUserId: string;
}

/** What the seam answers, in plain types (the district's own carry brands). */
type WorkshopPrincipalResolution =
  | { outcome: "resolved"; principalId: string; displayName: string }
  | { outcome: "unauthenticated" }
  | { outcome: "adoption-pending" };

/** What the district says about one email-keyed Workshop user. */
type WorkshopEmailKeyedUserMatch =
  | { email: string; outcome: "exact-single"; principalId: string }
  | { email: string; outcome: "ambiguous" | "cross-district" | "unmatched" };

/**
 * The Workshop backend's `PRINCIPAL_RESOLVER` and `PRINCIPAL_MIGRATION` (SCHO-259, ADR-0014): the
 * kernel's `PrincipalResolver` and `PrincipalMigrationDirectory` (`@gadgets/workshop-shared/
 * principal-resolver`, matched by hand: ADR-0002). It trusts its caller to have verified the
 * Access token, so it is bound to the Workshop backend alone; unlike `DistrictApi`, holding it
 * says who people are. Nothing binds it until a deployment's cutover.
 */
@validateRpc()
export class DistrictPrincipalResolver extends WorkerEntrypoint<Cloudflare.Env> {
  /** The principal a verified Access sign-in is linked to, or `unauthenticated`. */
  async resolveAccessSignIn(signIn: WorkshopAccessSignIn): Promise<WorkshopPrincipalResolution> {
    try {
      return await districtObject(this.env, this.ctx.exports).resolveAccessSignIn(signIn);
    } catch {
      // Corrupt or unavailable directory records carry no sign-in authority and no safe details.
      return { outcome: "unauthenticated" };
    }
  }

  /**
   * Whether a principal this resolver returned is still an active person of the district, from the
   * live directory (SCHO-309). Unlike a sign-in, an unavailable directory rejects: the Workshop
   * treats no answer as lost standing and tears the principal's live capabilities down.
   */
  async principalStanding(principalId: string): Promise<{ outcome: "active" | "inactive" }> {
    return districtObject(this.env, this.ctx.exports).principalStanding(principalId);
  }

  /**
   * A single-use ticket naming `principalId` the owner of one new account of connector `vendorId`,
   * which the Workshop passes to that connector's `createAccount` (`account-owner.ts`); `refused`
   * unless the principal is an active person of the district now.
   */
  async issueAccountOwnerTicket(principalId: string, vendorId: string): Promise<AccountOwnerTicket> {
    return districtObject(this.env, this.ctx.exports).issueAccountOwnerTicket(principalId, vendorId);
  }

  /** Matches existing email-keyed Workshop users to the district's people. Links nothing. */
  async matchEmailKeyedUsers(users: WorkshopEmailKeyedUser[]): Promise<WorkshopEmailKeyedUserMatch[]> {
    return districtObject(this.env, this.ctx.exports).matchEmailKeyedUsers(users);
  }
}

/**
 * The `/api` surface as a service binding target: the release's backend binding
 * (`EDUCATEOS_DISTRICT_API`, see `SERVICE_PACKAGES` in scripts/release/manifest-lib.ts). Nothing in
 * the instance routes to it yet. Like the public fetch handler it serves only `/api/`, and every
 * request is verified by the district from scratch, so holding the binding grants nothing.
 */
export class DistrictApi extends WorkerEntrypoint<Cloudflare.Env> {
  /** Serves the district's `/api` surface. */
  override async fetch(request: Request): Promise<Response> {
    return serveApi(request, this.env, this.ctx.exports);
  }
}

function serveApi(request: Request, env: Cloudflare.Env, exports: Cloudflare.Exports): Promise<Response> | Response {
  if (!new URL(request.url).pathname.startsWith("/api/")) return new Response(null, { status: 404 });
  return districtObject(env, exports).fetch(request);
}

export default {
  /**
   * The district's `/api` surface; `/healthz`, a liveness probe that reads nothing and needs no
   * sign-in (a deployment exempts it from Access); and the LTI Tool's `/lti/*` endpoints (SCHO-177),
   * which platform users reach from their LMS, so a deployment exempts exactly those paths from
   * Access too; the pairing relay's `/connect-phone` page (SCHO-261); and, when configured, the
   * organization MCP endpoint and its metadata (SCHO-174), exempt from Access too. Nothing else is served; a deployment that serves the district's UIs does so as
   * static assets in front of this handler.
   */
  async fetch(request, env, ctx): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;
    if (env.DISTRICT_BROWSER_ORIGIN && pathname.startsWith("/admin/api/")) {
      if (url.origin !== env.DISTRICT_BROWSER_ORIGIN) return new Response(null, { status: 404 });
      if (request.method !== "GET" && request.method !== "HEAD" && request.headers.get("origin") !== url.origin) {
        return new Response(null, { status: 403 });
      }
      const district = districtObject(env, ctx.exports);
      if (!request.headers.has(ACCESS_ASSERTION_HEADER) || !await district.authenticate(request)) return new Response(null, { status: 401 });
      url.pathname = pathname.slice("/admin".length);
      if (isBrowserAuthPath(url.pathname)) return new Response(null, { status: 404 });
      return district.fetch(new Request(url, request));
    }
    if (env.DISTRICT_BROWSER_ORIGIN && isBrowserAuthPath(pathname)) {
      if (new URL(request.url).origin !== env.DISTRICT_BROWSER_ORIGIN) return new Response(null, { status: 404 });
      return districtObject(env, ctx.exports).fetch(request);
    }
    if (pathname === "/healthz") return new Response("ok", { headers: { "content-type": "text/plain" } });
    // The public school manifest (ADR-0014): no sign-in, so a deployment exempts it from Access too.
    if (pathname === SCHOOL_MANIFEST_PATH) {
      // The name is the directory's (SCHO-344); the configured one stands in when it cannot be read.
      const districtName = request.method === "GET" || request.method === "HEAD"
        ? await Promise.resolve().then(() => districtObject(env, ctx.exports).districtName()).catch(() => undefined)
        : undefined;
      return serveSchoolManifest(request, { districtConfig: env.DISTRICT_CONFIG, settings: env.SCHOOL_MANIFEST, versionTag: env.CF_VERSION_METADATA?.tag, districtName });
    }
    if (pathname.startsWith("/lti/")) return districtObject(env, ctx.exports).fetch(request);
    // The pairing relay's connect page (SCHO-261). Its API, `/api/pair/*`, is under `/api/` below.
    if (pathname === CONNECT_PHONE_PATH) return districtObject(env, ctx.exports).fetch(request);
    // The organization MCP endpoint (SCHO-174): an OAuth protected resource whose callers bring
    // their own bearer tokens, so a deployment exempts these paths from Access. Off unless configured.
    if (MCP_PATHS.includes(pathname)) {
      if (readDistrictWorkerConfig(env.DISTRICT_CONFIG).mcp === undefined) return new Response(null, { status: 404 });
      return districtObject(env, ctx.exports).fetch(request);
    }
    // The CLR issuer's public verification documents (ADR-0009): read by any verifier with no
    // sign-in, so a deployment exempts them from Access too. Off unless configured.
    if (CLR_PATHS.includes(pathname)) {
      if (readDistrictWorkerConfig(env.DISTRICT_CONFIG).clr === undefined) return new Response(null, { status: 404 });
      return districtObject(env, ctx.exports).fetch(request);
    }
    if (isAiPath(pathname)) return aiDisabledResponse(request, env.AI_DEMO_URL);
    if (!env.DISTRICT_BROWSER_ORIGIN || pathname.startsWith("/api/")) return serveApi(request, env, ctx.exports);
    if (!env.ASSETS || new URL(request.url).origin !== env.DISTRICT_BROWSER_ORIGIN) return new Response(null, { status: 404 });
    if (request.method !== "GET" && request.method !== "HEAD") return new Response(null, { status: 405 });
    const asset = await env.ASSETS.fetch(request);
    if (!asset.headers.get("content-type")?.startsWith("text/html")) return asset;
    const district = districtObject(env, ctx.exports);
    const session = browserSessionToken(request);
    // Keep the enrolled administrator's existing Access login during staging enrollment.
    // A teacher carrying a district session is always resolved as that teacher.
    const accessAdmin = !session && (pathname === "/admin" || pathname.startsWith("/admin/")) &&
      request.headers.has(ACCESS_ASSERTION_HEADER) && await district.authenticate(request);
    if (!accessAdmin && (!session || !await district.hasBrowserSession(request))) {
      await asset.body?.cancel();
      const login = new URL("/auth/login", env.DISTRICT_BROWSER_ORIGIN);
      login.searchParams.set("next", pathname + new URL(request.url).search);
      return new Response(null, { status: 303, headers: { location: login.href, "cache-control": "private, no-store" } });
    }
    const transformed = new HTMLRewriter().on("head", { element(head) {
      head.append(accessAdmin ? '<meta name="educateos-access-api" content="/admin">' :
        '<meta name="educateos-logout" content="/auth/logout">', { html: true });
    } }).transform(asset);
    const page = new Response(transformed.body, transformed);
    page.headers.set("cache-control", "private, no-store");
    page.headers.delete("etag");
    return page;
  },
  /** The district's Cron Triggers (SCHO-189): notifications hourly, the family digest weekly. See schedule.ts. */
  async scheduled(controller, env, ctx): Promise<void> {
    ctx.waitUntil(districtObject(env, ctx.exports).runScheduled(controller.cron));
  },
} satisfies ExportedHandler<Cloudflare.Env>;
