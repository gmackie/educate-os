// The Workshop-facing half of a district, faked for the subrequest depth repro (../README.md).
//
// Mirrors the real call shape of packages/educateos-district-worker/src/worker.ts: each entrypoint
// method forwards to the district's Durable Object, so a standing check costs the same two hops
// (entrypoint, then object) as in production. Every principal resolves and stays active, and the
// policy allows everything: the repro is about where the calls sit, not what they decide.
//
// Each call first asks the repro's depth oracle (../depth-oracle.ts) whether the edge would have
// refused it, and if so throws the edge's own loop-limit error, as the platform would.

// Plain JavaScript, so scripts/tsconfig.json (Node types) leaves this Worker alone.

import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";

// Keep in step with ../depth-oracle.ts's probe (the same function is in instrumentation.patch).
const LOOP_LIMIT_MESSAGE = "Subrequest depth limit exceeded. This request looped back into the " +
    "Workers runtime too many times. This can happen e.g. if you have a Worker or Durable Object " +
    "that calls other Workers or objects recursively.";
async function depthProbe(label) {
  const token = crypto.randomUUID();
  console.log("repro.depth.probe", token);
  const response = await fetch("http://depth-oracle.repro/probe", {
    method: "POST", body: JSON.stringify({ token, label }),
  });
  if ((await response.json()).refuse) throw new Error(LOOP_LIMIT_MESSAGE);
}

export class FakeDistrictObject extends DurableObject {
  async principalStanding(_principalId) {
    await depthProbe("FakeDistrictObject.principalStanding");
    return { outcome: "active" };
  }

  async authorizeCapability(_request) {
    await depthProbe("FakeDistrictObject.authorizeCapability");
    return { outcome: "allow" };
  }
}

const district = env => env.DISTRICT_OBJECT.getByName("northfield");

export class DistrictPrincipalResolver extends WorkerEntrypoint {
  async resolveAccessSignIn(signIn) {
    await depthProbe("DistrictPrincipalResolver.resolveAccessSignIn");
    const principalId = signIn.subject.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 128);
    return { outcome: "resolved", principalId, displayName: principalId };
  }

  principalStanding(principalId) {
    return district(this.env).principalStanding(principalId);
  }

  issueAccountOwnerTicket(_principalId, _vendorId) {
    return { outcome: "refused" };
  }
}

export class DistrictWorkshopCapabilityPolicy extends WorkerEntrypoint {
  authorizeCapability(request) {
    return district(this.env).authorizeCapability(request);
  }
}

export default {
  fetch() {
    return new Response("repro district", { status: 404 });
  },
};
