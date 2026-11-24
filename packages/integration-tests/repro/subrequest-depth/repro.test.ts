// Subrequest depth repro (README.md): one J4-like agent turn in a school-mode Workshop, recorded
// through a streaming tail consumer so analyze.ts can rebuild every invocation's caller.
//
// The Workshop runs under the integration-test harness with a capability policy and a principal
// resolver bound (a fake district, ./district-fake), signs in through a fake Cloudflare Access
// issuer, and answers model calls from a script: 13 `executeCode` steps, each reading the ambient
// test gatekeeper three times (the stand-in for SCHOOL tool calls), spaced so that the turn passes
// the 60-second standing rechecks. At REOPEN_AT_MS a second connection opens the workspace, as the
// browser's reopen does (useWorkspaceOpen.ts). Nothing fails locally, since workerd enforces no
// loop depth; the recorded events are the result.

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

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, "out");

const STEPS = Number(process.env.REPRO_STEPS ?? 13);
const STEP_DELAY_MS = Number(process.env.REPRO_STEP_DELAY_MS ?? 4_500);
const REOPEN_AT_MS = Number(process.env.REPRO_REOPEN_AT_MS ?? 53_000);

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
const events: unknown[] = [];
const tailSink: Handler = async (url, method, _headers, request) => {
  if (url.host !== "tail-sink.repro" || method !== "POST") return null;
  events.push(...await request.json() as unknown[]);
  return new Response(null, { status: 204 });
};

// --- The scripted model: a J4-like turn. ---
const SCHOOL_CALLS = ["list assignments", "list submissions", "get submitted work"];
const code = (step: number) => `export default async function(self, env) {
  // Step ${step}: ${SCHOOL_CALLS.join(", ")} (each a SCHOOL call in production).
  for (const call of ${JSON.stringify(SCHOOL_CALLS)}) console.log(call, await env.TEST_AMBIENT.readValue());
}`;
const delayed = <T extends object>(step: T): T & { after: Promise<void> } => Object.defineProperty(
    step, "after", { get: () => new Promise<void>(resolve => setTimeout(resolve, STEP_DELAY_MS)) }) as T & { after: Promise<void> };
const script: ChatCompletionStep[] = [
  ...Array.from({ length: STEPS }, (_, i) => delayed({
    toolCall: { id: `step-${i + 1}`, name: "executeCode", arguments: { code: code(i + 1) } },
  })),
  { text: "Here is what your class submitted." },
];
const model = scriptedChatCompletions(script);
const network = new NetworkInterceptor({ handlers: [accessCerts, tailSink, model.handler] });

const TAIL = [{ service: "repro-tail" }];
const traced = (config: WorkerConfig) => {
  (config as WorkerConfig & { streaming_tail_consumers?: unknown }).streaming_tail_consumers = TAIL;
};

let harness: Harness;

beforeAll(async () => {
  network.install();
  harness = await startHarness({
    enableGadgetExecution: true,
    gatekeepers: [{ binding: TEST_GATEKEEPER_BINDING, dir: TEST_GATEKEEPER_DIR, patch: traced }],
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
  const reopenTimer = setTimeout(() => {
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
  writeFileSync(join(OUT, "events.json"), JSON.stringify({ marks, events }));
  writeFileSync(join(OUT, "model-requests.json"), JSON.stringify(model.requests, null, 1));
  console.log(`wrote ${events.length} tail events to ${join(OUT, "events.json")}`);

  expect(result.outcome).toEqual({ status: "completed" });
  expect(model.remainingSteps()).toBe(0);
}, 15 * 60_000);
