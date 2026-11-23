// The workerd suite's main module: the gatekeeper's own exports, Northfield's district service as
// the injected `EDUCATEOS_DISTRICT` binding, a stand-in for the Workshop's connect callback, and a
// hook Durable Object that runs the gatekeeper facet the way the overseer does, through ctx.facets.

import { DurableObject, RpcStub, RpcTarget, WorkerEntrypoint } from "cloudflare:workers";
import type {
  ActionDescription,
  ApprovalQueue,
  GatekeeperConnectCallback,
  ConnectHandoff,
  GatekeeperUser,
  GatekeeperUserVerifier,
  GitCache,
  GadgetSourceCheckpoint,
  ObservationDescription,
} from "@gadgets/workshop-shared/gatekeeper";
import type { VerifiedPrincipal } from "@educateos/contracts";
import type { SchoolToolService } from "../../src/district.ts";
import type { SchoolAppApi } from "../../src/school-app-api.ts";
import type { SchoolToolCallResult } from "../../src/session.ts";
import type { EducateOsAccount, EducateOsGatekeeper } from "../../src/worker.ts";
import { northfieldDistrict } from "../district.ts";

export { default } from "../../src/worker.ts";
// Named one by one: Vitest's ctx.exports analyzer does not follow `export *`.
export { GatekeeperVendor, EducateOsAccount, EducateOsAccountObject, EducateOsGatekeeper, EducateOsVerifier } from "../../src/worker.ts";

/**
 * The district's pages and the streams its Durable Object hop sends back: pages answer after
 * `latencyMs` (a district kept busy, as starting a chat keeps it); `served` counts the pages, and
 * `streams` and `streamsFinished` the response bodies the hop sent across the binding and those
 * since read to the end or cancelled. A stream sent but never finished is a call left open.
 */
export const districtPages = { latencyMs: 0, served: 0, streams: 0, streamsFinished: 0 };

/** The district's own pages: a student's `/api/me` and classes for the sidebar, and an echo of anything else. */
async function servePage(servedAs: VerifiedPrincipal, request: Request): Promise<Response> {
  const path = new URL(request.url).pathname;
  await scheduler.wait(districtPages.latencyMs);
  districtPages.served += 1;
  return Response.json(path === "/api/me" ? { kind: "student", roles: [], enrollments: [{ role: "student" }] }
    : path === "/api/student/offerings" ? []
    : { servedAs, method: request.method, path });
}

/** A body that counts whether its reader ever finished it: produced only when read, so it can tell. */
function countedBody(bytes: ArrayBuffer): ReadableStream<Uint8Array> {
  districtPages.streams += 1;
  let finished = false;
  const finish = () => {
    if (!finished) districtPages.streamsFinished += 1;
    finished = true;
  };
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      controller.enqueue(new Uint8Array(bytes));
      controller.close();
      finish();
    },
    cancel: finish,
  }, { highWaterMark: 0 });
}

/** Northfield, shared by every test in this isolate. */
export const district = northfieldDistrict({ pages: servePage });

/** The digest each approval the district received carried. */
export const approvedDigests: (string | undefined)[] = [];

/**
 * The owner tickets the district issued to the Workshop: whom each names and for which connector.
 * The real district's are covered by the district Worker's account-owner.test.ts.
 */
export const ownerTickets = new Map<string, { principal: VerifiedPrincipal; vendorId: string }>();

/** Northfield's district service, as the district deployment would expose it. */
export class FakeDistrict extends WorkerEntrypoint<Cloudflare.Env> implements SchoolToolService {
  authenticate(request: Request) {
    return district.service.authenticate(request);
  }
  /** Redeems an owner ticket once, as the real district does. */
  async redeemAccountOwnerTicket(ticket: string, vendorId: string) {
    const issued = ownerTickets.get(ticket);
    ownerTickets.delete(ticket);
    if (issued === undefined || issued.vendorId !== vendorId) return null;
    // A copy made here: the test file's objects cross into this entrypoint as proxies.
    return { principalId: issued.principal.principalId, districtId: issued.principal.districtId };
  }
  listTools() {
    return district.service.listTools();
  }
  callTool(subject: VerifiedPrincipal, name: string, args: unknown) {
    return district.service.callTool(subject, name, args);
  }
  approveChange(approver: VerifiedPrincipal, approvalId: string, options?: { digest?: string }) {
    approvedDigests.push(options?.digest);
    return district.service.approveChange(approver, approvalId, options);
  }
  declineChange(decider: VerifiedPrincipal, approvalId: string, reason: string) {
    return district.service.declineChange(decider, approvalId, reason);
  }
  async gadgetAssessmentRead(principal: VerifiedPrincipal, assignmentId: string) {
    if (principal.principalId !== "prn_nf-student-amara" || assignmentId !== "asg_lab") {
      return { status: 403, body: "{}", correlationId: null };
    }
    return { status: 200, body: JSON.stringify({ assignmentId, blueprint: { blueprint: { id: "lab", commitId: "a".repeat(40), sourceDigest: `sha256:${"b".repeat(64)}` } } }), correlationId: null };
  }
  async gadgetAssessmentSubmit(principal: VerifiedPrincipal, assignmentId: string, request: unknown) {
    const access = await this.gadgetAssessmentRead(principal, assignmentId);
    if (access.status !== 200) return access;
    assessmentWrites.push({ principal, assignmentId, request });
    return { status: 201, body: "{}", correlationId: null };
  }
  async gadgetAssessmentSubmitCheckpoint(principal: VerifiedPrincipal, assignmentId: string, request: unknown) {
    const access = await this.gadgetAssessmentRead(principal, assignmentId);
    if (access.status !== 200) return access;
    if (!checkpointPolicy.allowed) return { status: 403, body: "{}", correlationId: null };
    checkpointWrites.push({ principal, assignmentId, request });
    return { status: 201, body: "{}", correlationId: null };
  }
  /** Through a Durable Object, as the district's stateless entrypoint reaches its `DistrictObject`. */
  serveAs(principal: VerifiedPrincipal, request: Request) {
    return this.env.DISTRICT_PAGES.getByName("northfield").serveAs(principal, request);
  }
}

/**
 * The district's Durable Object hop. A Durable Object's call runs on when its caller is cancelled,
 * so whatever it answers is handed to a caller that may no longer be there to read it.
 */
export class FakeDistrictObject extends DurableObject<Cloudflare.Env> {
  async serveAs(principal: VerifiedPrincipal, request: Request) {
    const answer: unknown = await district.service.serveAs(principal, request);
    if (!(answer instanceof Response)) return answer as Awaited<ReturnType<SchoolToolService["serveAs"]>>;
    // A Response, as serveAs answered before it answered data: read whole here, as the district's
    // object did, and sent on as a body the binding streams to the caller.
    const bytes = await answer.arrayBuffer();
    return new Response(countedBody(bytes), { status: answer.status, headers: answer.headers }) as never;
  }
}

/** Submission calls received through the binding (domain policy is tested in district-app). */
export const assessmentWrites: { principal: VerifiedPrincipal; assignmentId: string; request: unknown }[] = [];

/** Binding observations; real district artifact and replay behavior is covered in district-app. */
export const checkpointWrites: { principal: VerifiedPrincipal; assignmentId: string; request: unknown }[] = [];
/** Simulates policy changing while a durable action waits for the user. */
export const checkpointPolicy = { allowed: true };

/** How many accounts the Workshop's connect callback was handed. */
export const completions = { count: 0 };

/** Stands in for the Workshop's connect callback. */
export class TestConnectCallback extends WorkerEntrypoint {
  async complete(_user: Fetcher<GatekeeperUser>): Promise<ConnectHandoff> {
    completions.count += 1;
    return { targetOrigin: "https://district.example", ticket: `ticket-${completions.count}` };
  }
}

/**
 * A stateless Workshop request that reads an account's sidebar entries but gives up after
 * `withinMs`, as `getAccountAppNav`'s race does, and then ends with that read still in flight.
 */
export class NavCaller extends WorkerEntrypoint<Cloudflare.Env> {
  async navWithin(accountObjectId: string, withinMs: number): Promise<string> {
    const account = this.ctx.exports.EducateOsAccount({ props: { accountObjectId } });
    return Promise.race([
      account.getAppNav().then((nav) => `answered ${JSON.stringify(nav)}`, (error: unknown) => `failed: ${String(error)}`),
      scheduler.wait(withinMs).then(() => "abandoned"),
    ]);
  }
}

// The test-only entrypoint, which the generated exports type (from src/worker.ts) does not know.
type TestExports = {
  TestConnectCallback(options: object): Fetcher<GatekeeperConnectCallback>;
  NavCaller(options: object): Fetcher<NavCaller>;
};

/** Stands in for collaborators' verifiers and the overseer's git cache, neither of which is called. */
class Unused extends RpcTarget {}

/** Records what a session sends the Workshop's approval queue. */
class TestApprovalQueue extends RpcTarget {
  readonly observations: ObservationDescription[] = [];
  readonly actions: { id: number; description: ActionDescription }[] = [];

  async getCurrentGadgetCheckpoint(): Promise<GadgetSourceCheckpoint> {
    return {
      format: "workshop.gadget-source.v1", policy: "educateos-source-v1",
      workspaceId: "owner-workspace", gadgetId: 1, commitId: "c".repeat(40),
      sourceDigest: `sha256:${"d".repeat(64)}`, blueprint: { id: "lab", commitId: "a".repeat(40) },
      files: [["main.ts", "export default { answer: 42 };"]],
    };
  }

  async authorizeObservation(description: ObservationDescription): Promise<void> {
    this.observations.push(description);
  }

  async submitAction(id: number, description: ActionDescription): Promise<void> {
    this.actions.push({ id, description });
  }
}

/** What one tool call through the facet did. */
export interface FacetCall {
  result: SchoolToolCallResult;
  observations: string[];
  actions: { id: number; title: string; autoApprovable: boolean }[];
}

/** What following a connect link answered. */
export interface LinkResponse {
  status: number;
  body: string;
}

/**
 * Runs the Worker as the Workshop and the overseer do: starting connect flows and following their
 * links, and installing an account's gatekeeper facet through ctx.facets.
 */
export class TestHooks extends DurableObject<Cloudflare.Env> {
  /** Starts a connect flow, as the Workshop does, and returns the link. */
  async startConnect(): Promise<string> {
    const callback = (this.ctx.exports as unknown as TestExports).TestConnectCallback({});
    const { url } = await this.ctx.exports.GatekeeperVendor({}).connectAccount(callback);
    return url;
  }

  /** Follows a connect link in a browser signed in to the district as `who`, if anyone. */
  async follow(url: string, method: "GET" | "POST", who?: string): Promise<LinkResponse> {
    const headers: Record<string, string> = who === undefined ? {} : { "x-test-principal": who };
    const response = await this.ctx.exports.default.fetch(new Request(url, { method, headers }));
    return { status: response.status, body: await response.text() };
  }

  /** Reads the account's sidebar entries from a stateless request that gives up after `withinMs`. */
  async navWithin(accountObjectId: string, withinMs: number): Promise<string> {
    return (this.ctx.exports as unknown as TestExports).NavCaller({}).navWithin(accountObjectId, withinMs);
  }

  /**
   * Reads the account's sidebar entries here, in a Durable Object as the Workshop's user object
   * does, giving up after `withinMs`; the read runs on, since nothing here is cancelled.
   */
  async navRaced(accountObjectId: string, withinMs: number): Promise<string> {
    const account = this.ctx.exports.EducateOsAccount({ props: { accountObjectId } });
    return Promise.race([
      account.getAppNav().then((nav) => `answered ${JSON.stringify(nav)}`, (error: unknown) => `failed: ${String(error)}`),
      scheduler.wait(withinMs).then(() => "abandoned"),
    ]);
  }

  /** Revokes an account, as the Workshop does when the person disconnects it. */
  /** Opens the account's School app and sends one request through it, or returns why it was refused. */
  async schoolAppRequest(accountObjectId: string, method: "GET" | "POST", path: string, body: string | null):
      Promise<{ html: string; title: string | undefined; reply?: { status: number; body: string }; refused?: string }> {
    const account = this.ctx.exports.EducateOsAccount({ props: { accountObjectId } });
    const description = await account.describe();
    // The School app redeems no picker tickets, so any service stands in for the exchange.
    const exchange = (this.ctx.exports as unknown as TestExports).TestConnectCallback({}) as never;
    const frame = await account.startAppUi({ isAdmin: false, userSelectionExchange: exchange });
    // The frame's capability, as the School app calls it.
    const ui = frame.ui as unknown as SchoolAppApi & Disposable;
    const result = { html: frame.iframeHtml, title: description.providesUi?.title };
    try {
      const reply = await ui.request(method, path, body);
      return { ...result, reply: { status: reply.status, body: reply.body } };
    } catch (error) {
      return { ...result, refused: String(error) };
    } finally {
      ui[Symbol.dispose]();
    }
  }

  async revoke(accountObjectId: string): Promise<void> {
    await this.ctx.exports.EducateOsAccount({ props: { accountObjectId } }).revoke();
  }

  async #facet(accountObjectId: string) {
    const account = this.ctx.exports.EducateOsAccount({ props: { accountObjectId } });
    const facetClass = await account.getSingletonGatekeeperClass();
    return this.ctx.facets.get<EducateOsGatekeeper>(`school-${accountObjectId}`, () => ({ class: facetClass }));
  }

  /**
   * Creates an account from an owner ticket, as the Workshop provisions one, then calls one tool
   * through it. Returns why the account was refused, if it was.
   */
  async provision(ownerTicket: string | undefined, name: string, args: Record<string, unknown>):
      Promise<{ call: FacetCall } | { refused: string }> {
    let account;
    try {
      account = await this.ctx.exports.GatekeeperVendor({}).createAccount(ownerTicket) as unknown as Fetcher<EducateOsAccount>;
    } catch (error) {
      return { refused: error instanceof Error ? error.message : String(error) };
    }
    const facetClass = await account.getSingletonGatekeeperClass();
    const facet = this.ctx.facets.get<EducateOsGatekeeper>(`school-provisioned-${crypto.randomUUID()}`, () => ({ class: facetClass }));
    const queue = new TestApprovalQueue();
    using session = await facet.startSession(new RpcStub(queue) as unknown as ApprovalQueue);
    const result = await session.callTool(name, args);
    return { call: {
      result,
      observations: queue.observations.map((o) => o.title),
      actions: queue.actions.map(({ id, description }) => ({ id, title: description.title, autoApprovable: description.autoApprovable === true })),
    } };
  }

  /** Calls one tool through a fresh session, with the agent's name and arguments. */
  async callTool(accountObjectId: string, name: string, args: Record<string, unknown>): Promise<FacetCall> {
    const queue = new TestApprovalQueue();
    // Only the two methods a session calls are implemented.
    using session = await (await this.#facet(accountObjectId)).startSession(new RpcStub(queue) as unknown as ApprovalQueue);
    const result = await session.callTool(name, args);
    return {
      result,
      observations: queue.observations.map((o) => o.title),
      actions: queue.actions.map(({ id, description }) => ({ id, title: description.title, autoApprovable: description.autoApprovable === true })),
    };
  }

  /** Exercises the real returned RPC capability and queue, not a standalone adapter. */
  async submitAssessment(accountObjectId: string, assignmentId: string) {
    const queue = new TestApprovalQueue();
    using session = await (await this.#facet(accountObjectId)).startSession(new RpcStub(queue) as unknown as ApprovalQueue);
    using assessment = await session.assessment(assignmentId);
    const view = await assessment.read();
    await assessment.submit([{ artifactId: "art_lab", revisionId: "rev_one" }]);
    return { view, observations: queue.observations.length, actionId: queue.actions[0]!.id };
  }

  /** A fresh trusted queue supplies the snapshot, and the session is disposed before approval. */
  async submitCheckpoint(accountObjectId: string) {
    const queue = new TestApprovalQueue();
    using session = await (await this.#facet(accountObjectId)).startSession(new RpcStub(queue) as unknown as ApprovalQueue);
    using assessment = await session.assessment("asg_lab");
    const preview = await assessment.previewCurrentGadget();
    await assessment.submitCurrentGadget(JSON.parse(preview).requestId);
    return { preview, action: queue.actions[0]!, observations: queue.observations.length };
  }

  /** A person declines the pending action without calling the district. */
  async reject(accountObjectId: string, actionId: number): Promise<void> {
    await (await this.#facet(accountObjectId)).rejectAction(actionId);
  }

  /** Evicts the gatekeeper facet while preserving its durable action journal. */
  restart(accountObjectId: string): void {
    this.ctx.facets.abort(`school-${accountObjectId}`, new Error("test restart"));
  }

  /** Keep expected RPC refusals inside the request's lifetime. */
  async submitAssessmentFailure(accountObjectId: string, assignmentId: string): Promise<string> {
    try {
      await this.submitAssessment(accountObjectId, assignmentId);
      return "did not throw";
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }

  /** Calls one tool, expecting the session to throw. Returns the message. */
  async callToolFailure(accountObjectId: string, name: string, args: Record<string, unknown>): Promise<string> {
    try {
      await this.callTool(accountObjectId, name, args);
      return "did not throw";
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }

  /** The action kinds the facet would let the Workshop approve without a person. */
  async autoApprovableKinds(accountObjectId: string): Promise<string[]> {
    return (await (await this.#facet(accountObjectId)).getAutoApprovableActions()).map((kind) => kind.tag);
  }

  /** A person's approval in the Workshop. Returns the error message, or null. */
  async apply(accountObjectId: string, actionId: number): Promise<string | null> {
    try {
      // The overseer always passes a git cache; school changes never touch it.
      const cache = new RpcStub(new Unused()) as unknown as RpcStub<GitCache>;
      await (await this.#facet(accountObjectId)).applyAction(actionId, cache);
      return null;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }

  /** A collaborator opening the workspace. Returns the refusal, or null. */
  async addObserver(accountObjectId: string): Promise<string | null> {
    try {
      const verifier = new RpcStub(new Unused()) as unknown as Fetcher<GatekeeperUserVerifier>;
      await (await this.#facet(accountObjectId)).addObserver("observer-1", verifier);
      return null;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }
}
