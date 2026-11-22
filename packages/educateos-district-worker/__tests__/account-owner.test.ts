// Account owner tickets: how the School account a person gets by default is bound to the principal
// the district resolved from their own sign-in. The Workshop's principal resolver issues a ticket
// for a principal; only the EducateOS connector's district binding redeems it, once, for its own
// vendor ID, briefly, and only for someone still active. Over real service bindings and SQLite.
import { env, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import { NORTHFIELD } from "@educateos/fixtures";
import { ACCOUNT_OWNER_TICKET_TTL_MS, accountOwnerTickets } from "../src/account-owner.ts";

const amara = NORTHFIELD.principals.find((p) => p.id === "prn_nf-student-amara")!;
const rivera = "prn_nf-teacher-rivera";
const district = () => env.DISTRICT.getByName(NORTHFIELD.district.id);

// Changes the stored principal row directly, as principal-resolver-freshness.test.ts does.
async function changeAmara(change: Record<string, unknown>) {
  await runInDurableObject(district(), (_instance, state) => {
    const row = state.storage.sql.exec<{ record_json: string }>(
      "SELECT record_json FROM academic_principals WHERE id = ?", amara.id,
    ).one();
    state.storage.sql.exec("UPDATE academic_principals SET record_json = ? WHERE id = ?",
      JSON.stringify({ ...JSON.parse(row.record_json), ...change }), amara.id);
    state.storage.sql.exec("UPDATE academic_directory SET version = version + 1 WHERE singleton = 1");
  });
}

afterEach(async () => { await changeAmara(amara); });

// Issues a ticket for the EducateOS connector, which must be issued.
async function issue(principalId: string): Promise<string> {
  const issued = await env.PRINCIPALS.issueAccountOwnerTicket(principalId, "educateos");
  if (issued.outcome !== "issued") throw new Error(`no ticket for ${principalId}`);
  return issued.ticket;
}

describe("account owner tickets over the resolver and school tools bindings", () => {
  it("names the principal it was issued for, to the connector it was issued for, once", async () => {
    const ticket = await issue(rivera);
    expect(ticket).toMatch(/^eaot_[A-Za-z0-9_-]{43}$/);
    expect(await env.TOOLS.redeemAccountOwnerTicket(ticket, "educateos"))
      .toStrictEqual({ principalId: rivera, districtId: NORTHFIELD.district.id });
    expect(await env.TOOLS.redeemAccountOwnerTicket(ticket, "educateos")).toBeNull();
  });

  it("is spent by a redemption for another connector", async () => {
    const ticket = await issue(rivera);
    expect(await env.TOOLS.redeemAccountOwnerTicket(ticket, "google")).toBeNull();
    expect(await env.TOOLS.redeemAccountOwnerTicket(ticket, "educateos")).toBeNull();
  });

  it("refuses forged and malformed tickets", async () => {
    await issue(rivera);
    for (const forged of ["eaot_" + "A".repeat(43), "eaot_short", "", "prn_nf-teacher-rivera", "x".repeat(4096)]) {
      expect(await env.TOOLS.redeemAccountOwnerTicket(forged, "educateos")).toBeNull();
    }
  });

  it("is issued only for an active person of the district, with a well-formed connector ID", async () => {
    const refused = { outcome: "refused" };
    for (const principalId of ["prn_nobody", "prn_rb-district-admin", "", "principal:prn_nf-teacher-rivera"]) {
      expect(await env.PRINCIPALS.issueAccountOwnerTicket(principalId, "educateos")).toStrictEqual(refused);
    }
    for (const vendorId of ["", "EducateOS", "educate os", "x".repeat(65)]) {
      expect(await env.PRINCIPALS.issueAccountOwnerTicket(rivera, vendorId)).toStrictEqual(refused);
    }
    await changeAmara({ status: "graduated" });
    expect(await env.PRINCIPALS.issueAccountOwnerTicket(amara.id, "educateos")).toStrictEqual(refused);
  });

  it("names no one who stopped being active after it was issued", async () => {
    const ticket = await issue(amara.id);
    await changeAmara({ status: "inactive" });
    expect(await env.TOOLS.redeemAccountOwnerTicket(ticket, "educateos")).toBeNull();
  });
});

describe("account owner ticket storage", () => {
  it("expires, keeps only a hash, and sweeps abandoned tickets", async () => {
    await runInDurableObject(env.DISTRICT.getByName("owner-ticket-storage"), async (_instance, state) => {
      let now = 1_000_000;
      const tickets = accountOwnerTickets(state.storage, () => now);
      const late = await tickets.issue("prn_a", "educateos");
      now += ACCOUNT_OWNER_TICKET_TTL_MS;
      expect(await tickets.redeem(late, "educateos")).toBeNull();

      const abandoned = await tickets.issue("prn_b", "educateos");
      const rows = () => state.storage.sql.exec<{ hash: string; principal_id: string }>(
        "SELECT hash, principal_id FROM educateos_account_owner_tickets").toArray();
      expect(rows()).toHaveLength(1);
      expect(rows()[0]!.hash).not.toContain(abandoned.slice(5));
      now += ACCOUNT_OWNER_TICKET_TTL_MS;
      const fresh = await tickets.issue("prn_c", "educateos");
      expect(rows().map((r) => r.principal_id)).toStrictEqual(["prn_c"]);
      expect(await tickets.redeem(fresh, "educateos")).toBe("prn_c");
      expect(rows()).toHaveLength(0);
    });
  });
});
