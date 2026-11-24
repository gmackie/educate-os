// Subrequest depth repro (README.md): one J4-like agent turn in a school-mode Workshop, recorded
// through a streaming tail consumer so analyze.ts can rebuild every invocation's caller.
//
// The Workshop runs under the integration-test harness with a capability policy and a principal
// resolver bound (a fake district, ./district-fake), signs in through a fake Cloudflare Access
// issuer, and answers model calls from a script: 13 `executeCode` steps, each reading the ambient
// test gatekeeper three times (the stand-in for SCHOOL tool calls), spaced so that the turn passes
// the 60-second standing rechecks. At REOPEN_AT_MS a second connection opens the workspace, as the
// browser's reopen does (useWorkspaceOpen.ts). Local workerd enforces no loop depth, so the repro
// enforces it (./depth-oracle.ts): the calls it probes throw the edge's loop-limit error once their
// emulated edge depth exceeds REPRO_DEPTH_LIMIT. The recorded events and out/summary.json are the
// result; the turn's outcome is reported, not asserted.

import { generateKeyPairSync, createSign, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it } from "vitest";
import { openAgentSession, type AgentSignIn } from "../../src/agent-session.ts";
import {
  startHarness, TEST_GATEKEEPER_BINDING, TEST_GATEKEEPER_DIR, TEST_VENDOR_ID, type Harness, type WorkerConfig,
} from "../../src/harness.ts";
import {
  scriptedChatCompletions, SCRIPTED_MODEL_CONFIG, SCRIPTED_MODEL_ID, SCRIPTED_MODEL_PROFILE,
  type ChatCompletionStep,
} from "../../src/mock-model.ts";
import { NetworkInterceptor, type Handler } from "../../src/network-interceptor.ts";
import { connect } from "../../src/rpc-client.ts";
import type { Event } from "./analyze.ts";
import { depthOracle } from "./depth-oracle.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, "out");

const STEPS = Number(process.env.REPRO_STEPS ?? 13);
const STEP_DELAY_MS = Number(process.env.REPRO_STEP_DELAY_MS ?? 4_500);
// 0 turns the reopen off.
const REOPEN_AT_MS = Number(process.env.REPRO_REOPEN_AT_MS ?? 53_000);
// Production-equivalent depth (edge depth plus the router) above which probed calls are refused;
// 0 turns enforcement off, which records depths only.
const DEPTH_LIMIT = Number(process.env.REPRO_DEPTH_LIMIT ?? 32);

// --- A fake Cloudflare Access issuer, for this run only. Never a real team or key. ---
const ACCESS_ISS = "https://northfield-repro.cloudflareaccess.example";
const ACCESS_AUD = "repro-access-audience";
const KID = "repro-key";
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwks = { keys: [{ ...publicKey.export({ format: "jwk" }), kid: KID, alg: "RS256", use: "sig" }] };

const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");

function accessJwt(subject: string): string {
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${b64({ alg: "RS256", kid: KID, typ: "JWT" })}.${b64({
    iss: ACCESS_ISS, aud: [ACCESS_AUD], sub: subject, email: `${subject}@northfield.example`,
    iat: now, exp: now + 3600,
  })}`;
  const signature = createSign("RSA-SHA256").update(unsigned).sign(privateKey).toString("base64url");
  return `${unsigned}.${signature}`;
}

const accessCerts: Handler = url =>
  url.origin === ACCESS_ISS && url.pathname === "/cdn-cgi/access/certs" ? Response.json(jwks) : null;

// --- The tail sink: every event the recorder posts. ---
const events: Event[] = [];
const tailSink: Handler = async (url, method, _headers, request) => {
  if (url.host !== "tail-sink.repro" || method !== "POST") return null;
  events.push(...await request.json() as Event[]);
  return new Response(null, { status: 204 });
};

// --- The scripted model: a J4-like turn. ---
const SCHOOL_CALLS = ["list assignments", "list submissions", "get submitted work"];
// Each read names its step and call (as an unreported subresource), so the oracle's probes show
// which reads ran, and whether any ran twice.
const code = (step: number) => `export default async function(self, env) {
  // Step ${step}: ${SCHOOL_CALLS.join(", ")} (each a SCHOOL call in production).
  for (const call of ${JSON.stringify(SCHOOL_CALLS)}) {
    console.log(call, await env.TEST_AMBIENT.readValue(false, false, [], ["step-${step}:" + call]));
  }
}`;
const delayed = <T extends object>(step: T): T & { after: Promise<void> } => Object.defineProperty(
    step, "after", { get: () => new Promise<void>(resolve => setTimeout(resolve, STEP_DELAY_MS)) }) as T & { after: Promise<void> };
const script: ChatCompletionStep[] = [
  ...Array.from({ length: STEPS }, (_, i) => delayed({
    toolCall: { id: `step-${i + 1}`, name: "executeCode", arguments: { code: code(i + 1) } },
  })),
  { text: "Here is what your class submitted." },
];
// The script is answered by the conversation's state, not by request count: a turn resumed after
// a restart may ask again for a step it already asked for, and gets the same answer. The step is
// the number of tool results the request carries.
const modelRequests: { toolResults: number; ts: number }[] = [];
const model: Handler = async (url, method, headers, request) => {
  if (method !== "POST" || !url.pathname.endsWith("/chat/completions")) return null;
  const body = await request.clone().json() as { messages?: { role: string }[] };
  const toolResults = body.messages?.filter(m => m.role === "tool").length ?? 0;
  const step = script[Math.min(toolResults, script.length - 1)];
  const single = scriptedChatCompletions([step]);
  const response = await single.handler(url, method, headers, request);
  if (single.remainingSteps() === 0) modelRequests.push({ toolResults, ts: Date.now() });
  return response;
};
const oracle = depthOracle(events, DEPTH_LIMIT > 0 ? DEPTH_LIMIT : Infinity);
const network = new NetworkInterceptor({ handlers: [accessCerts, tailSink, oracle.handler, model] });

const TAIL = [{ service: "repro-tail" }];
const traced = (config: WorkerConfig) => {
  (config as WorkerConfig & { streaming_tail_consumers?: unknown }).streaming_tail_consumers = TAIL;
};

let harness: Harness;

beforeAll(async () => {
  network.install();
  harness = await startHarness({
    enableGadgetExecution: true,
    gatekeepers: [{
      binding: TEST_GATEKEEPER_BINDING, dir: TEST_GATEKEEPER_DIR,
      patch: config => {
        traced(config);
        // Read only by instrumentation.patch's probe.
        config.vars = { ...config.vars, REPRO_DEPTH_ORACLE: "true" };
      },
    }],
    extraWorkers: [
      { dir: join(HERE, "district-fake"), patch: traced },
      { dir: join(HERE, "tail-recorder") },
    ],
    patchWorkshop: config => {
      traced(config);
      // instrumentation.patch gives each code run's Dynamic Worker a streaming tail, which the
      // loader allows only to a Worker with the experimental flag.
      const flags = (config as WorkerConfig & { compatibility_flags?: string[] });
      flags.compatibility_flags = [...flags.compatibility_flags ?? [], "experimental"];
      // School mode, as scripts/run-dev-server.ts sets it up.
      config.vars = {
        ...config.vars, CF_ACCESS_ISS: ACCESS_ISS, CF_ACCESS_AUD: ACCESS_AUD,
        REQUIRE_WORKSHOP_CAPABILITY_POLICY: "true", REQUIRE_PRINCIPAL_RESOLVER: "true",
        // Read only by instrumentation.patch's probes.
        REPRO_DEPTH_ORACLE: "true",
      };
      config.services = [
        ...config.services ?? [],
        { binding: "WORKSHOP_CAPABILITY_POLICY", service: "repro-district", entrypoint: "DistrictWorkshopCapabilityPolicy" },
        { binding: "PRINCIPAL_RESOLVER", service: "repro-district", entrypoint: "DistrictPrincipalResolver" },
        // Read only by instrumentation.patch, to trace each code run's Dynamic Worker.
        { binding: "REPRO_TAIL", service: "repro-tail" },
      ];
    },
  });
});

afterAll(async () => {
  try {
    await harness?.server.close();
  } finally {
    network.uninstall();
  }
});

it("records one J4-like turn", async () => {
  const started = Date.now();
  const subject = `teacher-${randomUUID()}`;
  const headers = () => ({ "cf-access-jwt-assertion": accessJwt(subject), Origin: harness.url.origin });
  const signIn: AgentSignIn = {
    connect: baseUrl => connect(baseUrl, headers()),
    signUp: async api => await api.authenticateFromCfAccess(),
    logIn: async api => await api.authenticateFromCfAccess(),
  };
  await using session = await openAgentSession(harness.url, {
    modelId: SCRIPTED_MODEL_ID,
    userModel: { profile: SCRIPTED_MODEL_PROFILE, config: SCRIPTED_MODEL_CONFIG },
    ambientVendorIds: [TEST_VENDOR_ID],
    signIn,
    turnTimeoutMs: 10 * 60_000,
  });

  const marks: { name: string; ts: number }[] = [];
  const mark = (name: string) => marks.push({ name, ts: Date.now() });

  // The browser's reopen, over a connection of its own.
  let reopen: Promise<void> | undefined;
  const reopenTimer = REOPEN_AT_MS <= 0 ? undefined : setTimeout(() => {
    reopen = (async () => {
      mark("reopen.start");
      using api = connect(harness.url, headers());
      using authenticated = await api.authenticateFromCfAccess();
      using workspace = await authenticated.openWorkspace(session.workspaceId);
      await workspace.getMetadata();
      mark("reopen.opened");
    })();
  }, REOPEN_AT_MS);

  mark("turn.start");
  const result = await session.runTurn("Show me what my class turned in for the essay, and their grades.");
  mark("turn.end");
  clearTimeout(reopenTimer);
  await reopen;

  // End the session, so its invocations end, then let their last tail events arrive.
  await session.close();
  await new Promise(resolve => setTimeout(resolve, 3_000));
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "events.json"), JSON.stringify({ marks, events, refused: [...oracle.refused] }));
  writeFileSync(join(OUT, "model-requests.json"), JSON.stringify(modelRequests, null, 1));
  console.log(`wrote ${events.length} tail events to ${join(OUT, "events.json")}`);

  // What the turn did: its outcome, restarts and resumes, and whether any read ran twice.
  const logs = events.filter(e => e.type === "log").map(e => e.message ?? "");
  const turnStart = marks.find(m => m.name === "turn.start")!.ts;
  const turnEnd = marks.find(m => m.name === "turn.end")!.ts;
  const reads = new Map<string, number>();
  for (const probe of oracle.probes) {
    const tag = /^TestSession\.readValue (step-.+)$/.exec(probe.label)?.[1];
    if (tag && !probe.refused) reads.set(tag, (reads.get(tag) ?? 0) + 1);
  }
  const summary = {
    depthLimit: DEPTH_LIMIT, steps: STEPS, stepDelayMs: STEP_DELAY_MS, reopenAtMs: REOPEN_AT_MS,
    outcome: result.outcome,
    finalAnswer: result.history.some(entry => JSON.stringify(entry).includes("Here is what your class submitted.")),
    turnWallMs: turnEnd - turnStart,
    totalWallMs: Date.now() - started,
    loopLimitRestarts: logs.filter(m => m.includes("workspace.loop.limit.restart")).length,
    resumes: logs.filter(m => m.includes("repro.agent.resume")).map(m => m),
    resumeExhausted: logs.filter(m => m.includes("agent.resume.exhausted")).length,
    standingFailures: logs.filter(m => m.includes("principal.standing.failed")).length,
    refusals: oracle.probes.filter(p => p.refused)
        .map(p => ({ at: ((p.ts - turnStart) / 1000).toFixed(2), label: p.label, depth: p.depth })),
    unresolvedProbes: oracle.probes.filter(p => p.note).length,
    maxProbeDepth: Math.max(0, ...oracle.probes.map(p => p.depth ?? 0)),
    modelRequestsByStep: modelRequests.map(r => r.toolResults),
    readsRun: reads.size,
    readsRunTwice: [...reads].filter(([, n]) => n > 1),
  };
  writeFileSync(join(OUT, "summary.json"), JSON.stringify(summary, null, 1));
  console.log("SUMMARY " + JSON.stringify(summary, null, 1));
  expect(result.outcome.status).toBeDefined();
}, 15 * 60_000);
