// ADR-0009 A2: who may make a student's competency attainment count. Only a teacher of the class,
// acting directly; a co-teacher, an administrator or any agent only proposes, and a student never
// asserts their own.
import { describe, expect, it } from "vitest";
import { courseResource, engineFor, P, req } from "./setup.ts";

const ENG9 = "off_nf-eng9-fall-p3";
const BIO_SPRING = "off_nf-bio-spring-p4";
const attainment = (owner = "prn_nf-student-amara", offeringId = ENG9) =>
  courseResource(offeringId, "competency-attainment", "course", { owner, id: "6f0e3a4a-0c1e-4c3b-9a55-1d0c2f3b4a5d" });

describe("competency attainment (ADR-0009 A2)", () => {
  it("lets a teacher of the class record, approve and withdraw one directly over HTTP", async () => {
    const { engine, audit } = engineFor();
    for (const action of ["create", "approve", "update"] as const) {
      expect((await engine.decide(req(P.rivera, action, attainment()))).decision.effect, action).toBe("allow");
      expect(audit.events.at(-1)?.ruleId).toBe("competency.attainment.teacher-direct");
    }
  });

  it("only lets a co-teacher, an administrator or an agent propose one", async () => {
    const { engine, audit } = engineFor();
    for (const [who, channel] of [[P.chen, "http"], [P.nfAdmin, "http"], [P.rivera, "agent"], [P.rivera, "mcp-tool"]] as const) {
      expect((await engine.decide(req(who, "create", attainment(), channel))).decision.effect, `${who.principalId} ${channel}`).toBe("require-approval");
      expect(audit.events.at(-1)?.ruleId).toBe("competency.attainment.needs-teacher-review");
      // A proposal never approves itself, nor anyone else's.
      expect((await engine.decide(req(who, "approve", attainment(), channel))).decision.effect).toBe("deny");
    }
  });

  it("never lets a student assert their own or anyone's, nor another class's teacher", async () => {
    const { engine } = engineFor();
    for (const action of ["create", "approve", "update"] as const) {
      expect((await engine.decide(req(P.amara, action, attainment("prn_nf-student-amara")))).decision.effect).toBe("deny");
      expect((await engine.decide(req(P.amara, action, attainment("prn_nf-student-elena")))).decision.effect).toBe("deny");
      expect((await engine.decide(req(P.patel, action, attainment()))).decision.effect).toBe("deny");
    }
    // A teacher is never their own student.
    expect((await engine.decide(req(P.rivera, "create", attainment("prn_nf-teacher-rivera")))).decision.effect).not.toBe("allow");
  });

  it("is read by the student it belongs to and the class's staff, and is read-only once the term is completed", async () => {
    const { engine } = engineFor();
    expect((await engine.decide(req(P.amara, "read", attainment()))).decision.effect).toBe("allow");
    expect((await engine.decide(req(P.elena, "read", attainment()))).decision.effect).toBe("deny");
    expect((await engine.decide(req(P.chen, "list", courseResource(ENG9, "competency-attainment", "course")))).decision.effect).toBe("allow");
    expect((await engine.decide(req(P.morgan, "create", attainment("prn_nf-student-amara", BIO_SPRING))))).toMatchObject({
      decision: { effect: "deny", reason: "term-not-active" },
    });
  });
});
