// The Workshop-facing half of a district, faked for the subrequest depth repro (../README.md).
//
// Mirrors the real call shape of packages/educateos-district-worker/src/worker.ts: each entrypoint
// method forwards to the district's Durable Object, so a standing check costs the same two hops
// (entrypoint, then object) as in production. Every principal resolves and stays active, and the
// policy allows everything: the repro is about where the calls sit, not what they decide.

// Plain JavaScript, so scripts/tsconfig.json (Node types) leaves this Worker alone.

import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";

export class FakeDistrictObject extends DurableObject {
  principalStanding(_principalId) {
    return { outcome: "active" };
  }

  authorizeCapability(_request) {
    return { outcome: "allow" };
  }
}

const district = env => env.DISTRICT_OBJECT.getByName("northfield");

export class DistrictPrincipalResolver extends WorkerEntrypoint {
  resolveAccessSignIn(signIn) {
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
