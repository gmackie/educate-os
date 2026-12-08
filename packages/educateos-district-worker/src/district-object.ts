import { isBrowserAuthPath } from "./browser-auth.ts";
import type { AccountOwnerTicket } from "./account-owner.ts";
import { districtPlannerRuntime } from "./planner-runtime.ts";
import type { GadgetAssessmentResponse } from "@educateos/district-app";
// The district's Durable Object: one per district, named by its district ID, holding every store
// of the district application in its SQLite storage and running the application itself
// (`startDistrict` in district.ts). The Worker's `/api` requests and both service entrypoints reach
// the district through it.
//
// Why one object. The application's stores are optimistic: each commit names the version it was
// planned against. Keeping them all in one object means each store's check and write run in one
// synchronous SQLite transaction, with no cross-object protocol, and the stores that cache what they
// read stay correct because this object is their only writer. The cost is throughput: one object
// serves the whole district, which suits a pilot district (see README.md).
//
// What is not atomic. No transaction spans two stores. A request that writes several (a submission
// writes artifact records and then assessment records; a roster apply writes the directory, then the
// roster sources, then the workspaces' grants) commits each in turn, exactly as it does over the
// in-memory stores. Between those commits the object may serve other requests, since the
// application awaits (WebCrypto, outbound fetches) between them; a request planned against a version
// another one has since replaced fails with `conflict` and is retried by its caller.
//
// Like the other Workers-only modules, this shell is checked by running it (`__tests__/`): the
// Workers runtime's typings reject the web-standard sources it composes (ADR-0009).
import { authorizeWorkshopCapability } from "./workshop-policy.ts";
import { readDistrictWorkerConfig } from "./config.ts";
import type { WorkshopCapabilityDescriptor, WorkshopCapabilityDecision } from "@gadgets/workshop-shared/capability-policy";
import { DurableObject } from "cloudflare:workers";
import type { JWTVerifyGetKey } from "jose";
import { createLogger } from "@gadgets/observability/logger";
import type { DistrictDirectorySnapshot, PrincipalId, VerifiedPrincipal } from "@educateos/contracts";
import type { DeviceId, DeviceRegistration, DeviceRevocation, DeviceTokens, DistrictApp } from "@educateos/district-app";
import type { AccessSignInResolution, EmailKeyedUserMatch } from "@educateos/identity";
import type { AdmittedSubjectRequest, GuardSubject, GuardSubjectRequest } from "@educateos/district-app/guard-directory";
import type { SchoolToolListing, SchoolToolOutcome, ToolDecisionOutcome } from "@educateos/policy";
import type { DistrictResponse } from "@educateos/gatekeeper";
import { MCP_PATHS, startDistrict, type District } from "./district.ts";
import type { DistrictDecisionLedger } from "./decision-ledger.ts";
import { discussionHallMonitor } from "./hall-monitor.ts";
import type { SendEmailBinding } from "./mail.ts";
import { jobForCron } from "./schedule.ts";
import { onLegacyTableMigrated, type LegacyTableReport } from "@educateos/contracts/legacy-tables";
import { LTI_API_PREFIX, type DistrictLti } from "./lti.ts";
import { readSchoolManifestSettings } from "./school-manifest.ts";
import { DEMO_API_PREFIX, type ShowcaseEvent } from "./showcase.ts";
import { DEMO_OPERATOR_PREFIX, type DemoOperatorEvent } from "./demo-operator.ts";
import { RECOVERY_PREFIX, serveRecovery, type RecoveryEvent, type RecoveryStorage } from "./recovery.ts";
import { accessAudiences, accessRequestVerifier } from "./access.ts";
import { configuredDistrictId } from "./district.ts";
import { CLR_PATHS } from "./clr.ts";

// Each table recovered from before the rename (SCHO-232), with its counts, so the migration's
// outcome in production can be read from the logs.
const legacyTableLogger = createLogger<LegacyTableReport>({ component: "educateos.district" });
onLegacyTableMigrated((report) => legacyTableLogger.info("a table from before the rename was migrated", { event: "legacy-tables.migrated", ...report }));

/** What the district logs: its ID, and a scheduled job's counts (SCHO-189). */
interface DistrictLogFields {
  districtId: string;
  week?: string;
  added?: number;
  emailed?: number;
  sent?: number;
  skipped?: number;
  failed?: number;
  alreadyDone?: number;
  revisionId?: string;
  /** A district export's record counts and size (SCHO-364): never its contents. */
  counts?: Record<string, number>;
  bytes?: number;
  /** A student archive's item and withheld counts (SCHO-371). */
  items?: number;
  withheld?: number;
  /** Which panel a Classroom grade read was for (SCHO-403). */
  surface?: "student" | "teacher";
  /** Decision ledger epochs sealed, or left unanchored, and the leaves sealed (ADR-0017). */
  epochs?: number;
  leaves?: number;
}

// The demo showcase's routes (SCHO-326): who did what, by counts and IDs.
const showcaseLogger = createLogger<Omit<ShowcaseEvent, "event" | "error">>({ component: "educateos.district.showcase" });

// The demo operator's seed routes (SCHO-326): outcomes by counts and IDs, never the token.
const operatorLogger = createLogger<Omit<DemoOperatorEvent, "event" | "error">>({ component: "educateos.district.demo-operator" });

const logger = createLogger<DistrictLogFields>({ component: "educateos.district" });

// Point-in-time recovery (SCHO-373): which bookmark, who asked; never the token.
const recoveryLogger = createLogger<Omit<RecoveryEvent, "event" | "error"> & { districtId: string }>({ component: "educateos.district.recovery" });

/** How long the object waits after answering a restore before it restarts, so the answer reaches the operator. */
const RESTORE_RESTART_DELAY_MS = 250;

/** One district's state and application. */
export class DistrictObject extends DurableObject<Cloudflare.Env> {
  #district: Promise<District> | undefined;

  /**
   * The keys Access assertions are verified with. Undefined uses the Access team's published
   * certs; the tests override it with a local key set.
   */
  protected accessKeys(): JWTVerifyGetKey | undefined {
    return undefined;
  }

  /**
   * The keys MCP access tokens are verified with (SCHO-174). Undefined uses the configured issuer's
   * JWKS URL; the tests override it with a synthetic issuer's key set.
   */
  protected mcpIssuerKeys(): JWTVerifyGetKey | undefined {
    return undefined;
  }

  /**
   * The fetch the Content Studio imports URLs with, after its own URL checks. On Workers `fetch`
   * cannot reach private networks, so those checks suffice (see `@educateos/harness/pinned-fetch`).
   */
  protected importFetch(url: string, init: RequestInit): Promise<Response> {
    return fetch(url, init);
  }

  /**
   * The Email Service binding notification and digest email is sent through (`SEND_EMAIL`,
   * declared in cloudflare.config.ts). Tests replace it with a recorder.
   */
  protected sendEmail(): SendEmailBinding | undefined {
    return this.env.SEND_EMAIL as SendEmailBinding | undefined;
  }

  /**
   * The fetch LTI platform calls go through: JWKS, tokens, AGS, NRPS and registration (SCHO-177).
   * Tests replace it with a synthetic platform.
   */
  protected platformFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    return fetch(input, init);
  }

  /** The fetch roster syncs reach their provider (Clever's Data API) with (SCHO-203). Tests replace it with a fake. */
  protected rosterFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    return fetch(input, init);
  }

  /**
   * The fetch discussion screening reaches Hall Monitor with (SCHO-305): through the `HALL_MONITOR`
   * service binding when there is one (SCHO-308), otherwise the global fetch. Tests replace it
   * with a fake.
   */
  protected hallMonitorFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const binding = this.env.HALL_MONITOR;
    return binding === undefined ? fetch(input, init) : binding.fetch(new Request(input, init));
  }

  /**
   * The fetch the analytics proxy reaches Cloudflare's API with (SCHO-263). Bound to `globalThis`,
   * as workerd requires of a fetch kept on an object. Tests replace it with recorded responses.
   */
  protected analyticsFetch(request: Request): Promise<Response> {
    return fetch.bind(globalThis)(request);
  }

  /** The release this district runs: what `SCHOOL_MANIFEST` says, else the Worker's version tag (SCHO-263). */
  #releaseVersion(): string | undefined {
    let release: string | undefined;
    try {
      release = readSchoolManifestSettings(this.env.SCHOOL_MANIFEST).release;
    } catch {
      release = undefined;
    }
    const tag = this.env.CF_VERSION_METADATA?.tag;
    return release ?? (typeof tag === "string" && tag !== "" ? tag : undefined);
  }

  /**
   * The storage point-in-time recovery reads bookmarks from and restores (SCHO-373). Local workerd
   * hands out bookmarks but keeps no history, so it refuses a restore; the tests replace it.
   */
  protected recoveryStorage(): RecoveryStorage {
    return this.ctx.storage;
  }

  /** Restarts the object so a scheduled restore takes effect (SCHO-373). The tests record it instead. */
  protected restartForRestore(): void {
    setTimeout(() => {
      try {
        this.ctx.abort("restoring the district to a point-in-time bookmark");
      } catch {
        // abort() resets the object and may throw in the calling context; the reset is what counts.
      }
    }, RESTORE_RESTART_DELAY_MS);
  }

  /** Serves the recovery routes, before and without the district application, which may not start. */
  #serveRecovery(request: Request): Promise<Response> {
    const config = readDistrictWorkerConfig(this.env.DISTRICT_CONFIG);
    const districtId = configuredDistrictId(this.env.DISTRICT_CONFIG);
    const keys = this.accessKeys();
    const log = recoveryLogger.with({ districtId });
    return serveRecovery(request, {
      districtId,
      token: this.env.RECOVERY_TOKEN,
      verifyAccess: (incoming) => accessRequestVerifier({
        issuer: this.env.CF_ACCESS_ISS ?? "",
        audiences: accessAudiences(this.env.CF_ACCESS_AUD),
        ...(keys === undefined ? {} : { keys }),
        ...(config.cleverSso === undefined ? {} : { clever: config.cleverSso }),
      })(incoming),
      storage: this.recoveryStorage(),
      restart: () => this.restartForRestore(),
      onEvent: ({ event, error, ...fields }) => {
        if (event === "district.recovery.failed") log.error("a point-in-time recovery request failed", { event, error, ...fields });
        else if (event === "district.recovery.refused") log.warn("a point-in-time recovery request was refused", { event, ...fields });
        else if (event === "district.recovery.restore") log.warn("the district is restoring to a point-in-time bookmark", { event, ...fields });
        else log.info("a point-in-time bookmark was read", { event, ...fields });
      },
    });
  }

  /** The running application, for subclasses that drive it directly (the tests). */
  protected async districtApp(): Promise<DistrictApp> {
    return (await this.#boot()).app;
  }

  /** The district's LTI Tool and Platform, if it runs one, for subclasses that drive it directly (the tests). */
  protected async districtLti(): Promise<DistrictLti | undefined> {
    return (await this.#boot()).lti;
  }

  /**
   * Serves the district's `/api` surface, the LTI administrators' `/api/lti/` routes among it, and
   * the LTI Tool's `/lti/` routes (SCHO-177), which are 404 when the deployment runs no LTI Tool.
   */
  override async fetch(request: Request): Promise<Response> {
    // Point-in-time recovery (SCHO-373) runs before the application starts, so a district that no
    // longer starts can still be restored. 404 unless the Worker has a RECOVERY_TOKEN.
    if (new URL(request.url).pathname.startsWith(RECOVERY_PREFIX)) return this.#serveRecovery(request);
    const { app, lti, mcp, showcase, demoOperator, clr, browser } = await this.#boot();
    const { pathname } = new URL(request.url);
    if (this.env.DISTRICT_BROWSER_ORIGIN && isBrowserAuthPath(pathname)) {
      return (await browser?.fetch(request)) ?? new Response(null, { status: 503, headers: { "cache-control": "no-store" } });
    }
    // The CLR issuer's public verification documents (ADR-0009): 404 unless the district has an issuer.
    if (CLR_PATHS.includes(pathname)) {
      const served = await clr?.serve(request);
      if (served !== undefined) return served;
      await request.body?.cancel();
      return Response.json({ code: "not-found", message: "This district issues no credentials." }, { status: 404 });
    }
    // The demo operator's seed routes (SCHO-326): their own bearer token, no Access sign-in; 404
    // unless the district is a demo one with a DEMO_OPERATOR_TOKEN.
    if (pathname.startsWith(DEMO_OPERATOR_PREFIX)) {
      if (demoOperator !== undefined) return demoOperator.serve(request);
      await request.body?.cancel();
      return Response.json({ code: "not-found", message: "No such route." }, { status: 404 });
    }
    // The demo showcase (SCHO-326): 404 on every district that is not a demo one.
    if (pathname.startsWith(DEMO_API_PREFIX)) {
      if (showcase !== undefined) return showcase.serve(request);
      await request.body?.cancel();
      return Response.json({ code: "not-found", message: "This district has no showcase." }, { status: 404 });
    }
    if (MCP_PATHS.includes(pathname)) {
      return mcp === undefined ? new Response(null, { status: 404 }) : mcp.fetch(request);
    }
    if (pathname.startsWith(LTI_API_PREFIX) || pathname.startsWith("/lti/")) {
      if (lti === undefined) return Response.json({ code: "not-found", message: "This district runs no LTI Tool." }, { status: 404 });
      if (pathname.startsWith(LTI_API_PREFIX)) return lti.serveAdmin(request);
      return (await lti.serveTool(request))!;
    }
    return app.fetch(request);
  }

  /** Checks a mint against current district state, never request roles. */
  async authorizeCapability(request: WorkshopCapabilityDescriptor): Promise<WorkshopCapabilityDecision> {
    return authorizeWorkshopCapability((await this.#boot()).app, readDistrictWorkerConfig(this.env.DISTRICT_CONFIG).workshopPolicy, request);
  }

  /** What the district says about a Workshop user, for the AI call guard. */
  async guardSubject(request: GuardSubjectRequest): Promise<GuardSubject | null> {
    return (await this.#boot()).app.guardDirectory.guardSubject(request);
  }

  /** What the district says now about an admitted call's principal, for the AI call guard. */
  async admittedSubject(request: AdmittedSubjectRequest): Promise<GuardSubject | null> {
    return (await this.#boot()).app.guardDirectory.admittedSubject(request);
  }

  /** The district's name as its directory now has it (SCHO-344), for the public school manifest. */
  async districtName(): Promise<string> {
    return (await (await this.#boot()).app.guardDirectory.ledgerDirectory()).district.name;
  }

  /** The profile-free directory the AI call guard's ledger resolves funding against. */
  async ledgerDirectory(): Promise<DistrictDirectorySnapshot> {
    return (await this.#boot()).app.guardDirectory.ledgerDirectory();
  }

  /** Verifies only the dedicated session before serving a district app page. */
  async hasBrowserSession(request: Request): Promise<boolean> {
    return !!(await (await this.#boot()).browser?.verify(request));
  }

  /** The principal a browser request is signed in as, for the EducateOS gatekeeper. */
  async authenticate(request: Request): Promise<VerifiedPrincipal | null> {
    return (await this.#boot()).tools.authenticate(request);
  }

  /** Reads only the connected student's configured assessment and own submissions. */
  async gadgetAssessmentRead(principal: VerifiedPrincipal, assignmentId: string): Promise<GadgetAssessmentResponse> {
    return (await this.#boot()).app.gadgetAssessmentRead(principal, assignmentId);
  }

  /** Applies a queued evidence submission after rechecking current ownership and policy. */
  async gadgetAssessmentSubmit(principal: VerifiedPrincipal, assignmentId: string, request: unknown): Promise<GadgetAssessmentResponse> {
    return (await this.#boot()).app.gadgetAssessmentSubmit(principal, assignmentId, request);
  }

  /** Stores approved Workshop source through immutable district artifacts and assessment. */
  async gadgetAssessmentSubmitCheckpoint(principal: VerifiedPrincipal, assignmentId: string, request: unknown): Promise<GadgetAssessmentResponse> {
    return (await this.#boot()).app.gadgetAssessmentSubmitCheckpoint(principal, assignmentId, request);
  }

  /** The district's school tools. */
  async listTools(): Promise<SchoolToolListing[]> {
    return (await this.#boot()).tools.listTools();
  }

  /** Runs one tool call for `subject` as an agent's; writes are queued for a person. */
  async callTool(subject: VerifiedPrincipal, name: string, args: unknown): Promise<SchoolToolOutcome> {
    return (await this.#boot()).tools.callTool(subject, name, args);
  }

  /** Approves a queued change as `approver`'s own decision, only as reviewed when given its `digest`. */
  async approveChange(approver: VerifiedPrincipal, approvalId: string, options?: { digest?: string }): Promise<ToolDecisionOutcome> {
    return (await this.#boot()).tools.approveChange(approver, approvalId, options);
  }

  /** Declines a queued change as `decider`'s own decision. */
  async declineChange(decider: VerifiedPrincipal, approvalId: string, reason: string): Promise<ToolDecisionOutcome> {
    return (await this.#boot()).tools.declineChange(decider, approvalId, reason);
  }

  /** Serves one `/api` request as `principal`'s own, for the EducateOS connector's school pages (SCHO-218). */
  async serveAs(principal: VerifiedPrincipal, request: Request): Promise<DistrictResponse> {
    return (await this.#boot()).tools.serveAs(principal, request);
  }

  // Devices (SCHO-261)

  /**
   * Registers a phone for `principalId` and issues its first tokens. The caller has already
   * established who the person is: the pairing relay, once the person approves on a signed-in
   * computer, or the browser sign-in path. Refused unless the principal is active here.
   */
  async registerDevice(principalId: PrincipalId, registration: DeviceRegistration): Promise<DeviceTokens> {
    return (await this.#boot()).app.devices.registerDevice(principalId, registration);
  }

  /** Revokes one device, for administrators and operators. Returns whether it was active. */
  async revokeDevice(deviceId: DeviceId, revocation: DeviceRevocation): Promise<boolean> {
    return (await this.#boot()).app.devices.revoke(deviceId, revocation);
  }

  /** Revokes every active device of a principal, for administrators and operators. Returns how many. */
  async revokePrincipalDevices(principalId: PrincipalId, revocation: DeviceRevocation): Promise<number> {
    return (await this.#boot()).app.devices.revokePrincipal(principalId, revocation);
  }

  /** Who a verified Access sign-in is, for the Workshop's principal resolver (SCHO-259). */
  async resolveAccessSignIn(signIn: unknown): Promise<AccessSignInResolution> {
    return (await this.#boot()).principals.resolveAccessSignIn(signIn);
  }

  /** Whether a Workshop principal is still an active person of this district (SCHO-309). */
  async principalStanding(principalId: unknown): Promise<{ outcome: "active" | "inactive" }> {
    return (await this.#boot()).principals.principalStanding(principalId);
  }

  /** A single-use ticket naming an active principal the owner of one new connector account. */
  async issueAccountOwnerTicket(principalId: unknown, vendorId: unknown): Promise<AccountOwnerTicket> {
    return (await this.#boot()).principals.issueAccountOwnerTicket(principalId, vendorId);
  }

  /** The principal a live account owner ticket for `vendorId` names, consuming it, or `null`. */
  async redeemAccountOwnerTicket(ticket: string, vendorId: string): Promise<VerifiedPrincipal | null> {
    return (await this.#boot()).tools.redeemAccountOwnerTicket!(ticket, vendorId);
  }

  /** Matches the Workshop's email-keyed users to the district's people (SCHO-259). */
  async matchEmailKeyedUsers(users: unknown): Promise<EmailKeyedUserMatch[]> {
    return (await this.#boot()).principals.matchEmailKeyedUsers(users);
  }

  /**
   * Runs the job a Cron Trigger names (SCHO-189): the hourly notification sweep, then whichever
   * roster sync is due (SCHO-203); or the weekly family digest. An expression the district does not
   * schedule runs nothing.
   */
  async runScheduled(cron: string): Promise<void> {
    const { app, decisionLedger, browser } = await this.#boot();
    const log = logger.with({ districtId: app.districtId });
    const job = jobForCron(cron);
    if (job === undefined) {
      log.warn("a Cron Trigger named no district job", { event: "district.cron.unknown" });
      return;
    }
    if (job === "digest") {
      log.info("a scheduled district job ran", { event: "district.cron.digest", ...await app.communication.runWeeklyDigest() });
      return;
    }
    if (browser) await browser.admit();
    // The roster sync runs whether or not the notification sweep did: neither failure costs the other.
    try {
      log.info("a scheduled district job ran", { event: "district.cron.notifications", ...await app.communication.runNotificationJob() });
    } finally {
      try {
        await this.#runRosterSync(app);
      } finally {
        // Sealing before the purge, so the purge can redact the family leaves just sealed.
        await this.#runLedgerSeal(app, decisionLedger);
        await this.#runHomeLearningPurge(app);
      }
    }
  }

  /** The hourly decision ledger seal (ADR-0017), when the district keeps a ledger: logged, never thrown. Counts only. */
  async #runLedgerSeal(app: DistrictApp, ledger: DistrictDecisionLedger | undefined): Promise<void> {
    if (ledger === undefined) return;
    const log = logger.with({ districtId: app.districtId });
    try {
      const outcome = await ledger.seal();
      if (!outcome.due) return;
      log.info("a scheduled district job ran", { event: "district.cron.decision-ledger.seal", epochs: outcome.epochs, leaves: outcome.leaves });
      if (outcome.unanchored > 0) {
        log.warn("a sealed decision root was not anchored", { event: "district.cron.decision-ledger.unanchored", epochs: outcome.unanchored });
      }
    } catch (error) {
      log.error("the decision ledger seal failed", { event: "district.cron.decision-ledger.seal.failed", error });
    }
  }

  /** The hourly home-learning retention purge (ADR-0016): logged, never thrown. Counts only. */
  async #runHomeLearningPurge(app: DistrictApp): Promise<void> {
    const log = logger.with({ districtId: app.districtId });
    try {
      const outcome = await app.homeLearning.purgeExpired();
      if (outcome.ran) {
        log.info("a scheduled district job ran", {
          event: "district.cron.home-learning.purge",
          deleted: outcome.practiceSessions?.deleted ?? 0,
          auditEvents: outcome.auditEvents,
          childSessions: outcome.childSessions,
          invitations: outcome.invitations,
        });
      }
    } catch (error) {
      log.error("the home-learning purge failed", { event: "district.cron.home-learning.purge.failed", error });
    }
  }

  /** The hourly roster sync: logged, never thrown, so one failure costs no other job. Counts and codes only. */
  async #runRosterSync(app: DistrictApp): Promise<void> {
    const log = logger.with({ districtId: app.districtId });
    try {
      const outcome = await app.rostering.runScheduledSync();
      if (!outcome.ran) {
        log.info("no roster sync ran", { event: "district.cron.roster.skipped", reason: outcome.reason });
        return;
      }
      const { run } = outcome;
      log.info("a roster sync ran", {
        event: "district.cron.roster",
        mode: run.mode,
        outcome: run.outcome,
        ...(run.errorCode === undefined ? {} : { errorCode: run.errorCode }),
        principalsDeactivated: run.counts.principals.deactivated,
        enrollmentsDeactivated: run.counts.enrollments.deactivated,
        grantsRevoked: outcome.grantsRevoked,
      });
    } catch (error) {
      log.error("the roster sync failed", { event: "district.cron.roster.failed", error });
    }
  }

  #boot(): Promise<District> {
    // A failed start is not kept, so the next request tries again (after a configuration fix, say).
    this.#district ??= this.#start().catch((error: unknown) => {
      this.#district = undefined;
      logger.error("the district failed to start", { event: "district.start.failed", error });
      throw error;
    });
    return this.#district;
  }

  async #start(): Promise<District> {
    const keys = this.accessKeys();
    const mcpKeys = this.mcpIssuerKeys();
    const sendEmail = this.sendEmail();
    const district = await startDistrict(
      this.ctx.storage,
      {
        config: this.env.DISTRICT_CONFIG,
        accessIssuer: this.env.CF_ACCESS_ISS,
        accessAudiences: this.env.CF_ACCESS_AUD,
        ltiToolOrigin: this.env.LTI_TOOL_ORIGIN,
        ltiPlatform: this.env.LTI_PLATFORM,
        cleverDistrictToken: this.env.CLEVER_DISTRICT_TOKEN,
        classroomServiceAccountKey: this.env.GOOGLE_CLASSROOM_SERVICE_ACCOUNT_KEY,
        deviceTokenSecret: this.env.DEVICE_TOKEN_SECRET,
        // Decision ledger anchoring (ADR-0017)
        decisionAnchorToken: this.env.DECISION_ANCHOR_TOKEN,
        // Operations (SCHO-263)
        analyticsToken: this.env.CF_ANALYTICS_TOKEN,
        analyticsAccountId: this.env.CF_ACCOUNT_ID,
        analyticsScripts: this.env.ANALYTICS_SCRIPTS,
        analyticsZoneTag: this.env.ANALYTICS_ZONE_TAG,
        releaseVersion: this.#releaseVersion(),
        // Marketplace (SCHO-209)
        marketplaceTrust: this.env.MARKETPLACE_TRUST,
        // Course library (SCHO-331)
        courseLibraryTrust: this.env.COURSE_LIBRARY_TRUST,
        // Demo showcase (SCHO-326)
        demoShowcase: this.env.DEMO_SHOWCASE,
        demoOperatorToken: this.env.DEMO_OPERATOR_TOKEN,
        // Product analytics (SCHO-350)
        productAnalytics: this.env.PRODUCT_ANALYTICS,
        // Comprehensive Learner Record (ADR-0009)
        clrSigningKey: this.env.CLR_SIGNING_KEY,
        clrRetiredKeys: this.env.CLR_RETIRED_KEYS,
      },
      {
        plannerRuntime: (policy, table, subject) => districtPlannerRuntime(policy, { model: this.env.PLANNER_AI, guard: this.env.PLANNER_AI_GUARD }, table, subject),
        importFetch: (url, init) => this.importFetch(url, init),
        ...(this.env.WORKSHOP_ASSESSMENT_RELEASES === undefined ? {} : {
          workshopReleases: this.env.WORKSHOP_ASSESSMENT_RELEASES,
        }),
        ...(this.env.AI_GUARD_USAGE === undefined ? {} : { guardLedger: this.env.AI_GUARD_USAGE }),
        // CourseKeep (ADR-0018 amendment 3): used only where DISTRICT_CONFIG.lms chooses it.
        ...(this.env.COURSEKEEP === undefined ? {} : { coursekeep: this.env.COURSEKEEP }),
        // SCHO-232: a configuration head policy cannot read is passed over; say so, once per revision.
        onUnreadableConfigRevision: (revisionId) => logger.error("a configuration revision cannot be read; policy falls back to the revision before it", {
          event: "config.revision.unreadable",
          revisionId,
        }),
        // SCHO-364: an administrator exported the district; counts and size only.
        onDistrictExported: ({ counts, bytes }) => logger.info("a district administrator exported the district", { event: "district.export", counts, bytes }),
        // SCHO-371: a student took their archive; counts and size only, never who or what.
        onStudentArchiveExported: ({ items, withheld, bytes }) => logger.info("a student exported their archive", { event: "student.archive.export", items, withheld, bytes }),
        platformFetch: (input, init) => this.platformFetch(input, init),
        rosterFetch: (input, init) => this.rosterFetch(input, init),
        // From Google Classroom (SCHO-403): Google's error codes only, never a body or token.
        onClassroomGradesUnavailable: ({ surface, error }) => logger.warn("a Classroom grade read was unavailable", { event: "district.classroom-grades.unavailable", surface, error }),
        discussionHallMonitor: (screening) => discussionHallMonitor({
          ...(this.env.HALL_MONITOR === undefined ? {} : { binding: { fetch: (request: Request) => this.hallMonitorFetch(request) } }),
          url: this.env.HALL_MONITOR_URL,
          signingKey: this.env.HALL_MONITOR_SIGNING_KEY,
          issuer: this.env.HALL_MONITOR_ISSUER,
          audience: this.env.HALL_MONITOR_AUDIENCE,
          fetch: (input, init) => this.hallMonitorFetch(input, init),
        }, screening),
        analyticsFetch: (request) => this.analyticsFetch(request),
        onShowcaseEvent: ({ event, error, ...fields }) => {
          if (event === "demo.showcase.failed") showcaseLogger.error("a showcase request failed", { event, error, ...fields });
          else showcaseLogger.info("a showcase request ran", { event, ...fields });
        },
        onDemoOperatorEvent: ({ event, error, ...fields }) => {
          if (event === "demo.operator.failed") operatorLogger.error("a demo operator request failed", { event, error, ...fields });
          else if (event === "demo.operator.refused") operatorLogger.warn("a demo operator request was refused", { event, ...fields });
          else operatorLogger.info("a demo operator request ran", { event, ...fields });
        },
        ...(keys === undefined ? {} : { accessKeys: keys }),
        ...(mcpKeys === undefined ? {} : { mcpKeys }),
        ...(sendEmail === undefined ? {} : { sendEmail }),
        ...(this.env.DISTRICT_BROWSER_ORIGIN && this.env.NATHAN_CLIENT_ID && this.env.NATHAN_CLIENT_SECRET &&
            this.env.NATHAN_AUTH && this.env.NATHAN_ACCESS && this.env.NATHAN_PROVISION ? { browser: {
          origin: this.env.DISTRICT_BROWSER_ORIGIN, clientId: this.env.NATHAN_CLIENT_ID, clientSecret: this.env.NATHAN_CLIENT_SECRET,
          auth: this.env.NATHAN_AUTH, access: this.env.NATHAN_ACCESS, provision: this.env.NATHAN_PROVISION,
        } } : {}),
        ...(this.env.NATHAN === undefined ? {} : { nathanBinding: this.env.NATHAN }),
        ...(this.env.GATEKEEPER === undefined ? {} : { gatekeeperFetch: (input: RequestInfo | URL, init?: RequestInit) => this.env.GATEKEEPER!.fetch(new Request(input, init)) }),
        ...(this.env.DECISION_ANCHOR === undefined ? {} : { decisionAnchorFetch: (input: RequestInfo | URL, init?: RequestInit) => this.env.DECISION_ANCHOR!.fetch(new Request(input, init)) }),
      },
    );
    if (district.browser) this.ctx.waitUntil(district.browser.admit());
    logger.with({ districtId: district.app.districtId }).info("the district started", { event: "district.started" });
    return district;
  }
}
