// ADR-0009: who may revoke a Comprehensive Learner Record the district issued. Only a district
// administrator, as a person; nobody else, and never through an agent.
import { describe, expect, it } from "vitest";
import { engineFor, P, req } from "./setup.ts";

const credentials = (districtId = P.nfAdmin.districtId) => ({ resource: { kind: "district", scope: { level: "district", districtId }, classification: "restricted" } }) as const;

describe("CLR revocation (ADR-0009)", () => {
  it("lets a district admin revoke a credential over HTTP", async () => {
    const { engine, audit } = engineFor();
    expect((await engine.decide(req(P.nfAdmin, "configure", credentials()))).decision.effect).toBe("allow");
    expect(audit.events.at(-1)?.ruleId).toBe("admin.district.credentials");
  });

  it("refuses school admins, teachers, students, agents and other districts' admins", async () => {
    const { engine } = engineFor();
    for (const who of [P.highPrincipal, P.morgan, P.rivera, P.amara, P.rbAdmin]) {
      expect((await engine.decide(req(who, "configure", credentials()))).decision.effect, who.principalId).toBe("deny");
    }
    expect((await engine.decide(req(P.nfAdmin, "configure", credentials(), "agent"))).decision.effect).toBe("deny");
    expect((await engine.decide(req(P.nfAdmin, "configure", credentials(P.rbAdmin.districtId)))).decision.effect).toBe("deny");
  });
});
