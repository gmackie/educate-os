import { env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { durableDistrictStores } from "@educateos/district-app/durable-stores";
import { readDistrictWorkerConfig } from "../src/config.ts";
import { admitDistrictBrowserPeople, type DistrictBrowserOptions } from "../src/district-browser.ts";
import { startDistrict } from "../src/district.ts";
import { stagingDistrictConfig } from "../scripts/staging-district-config.ts";
import { districtBrowserSessions } from "../src/district-browser-sessions.ts";

const origin = "https://district.example";
const issuer = origin + "/api/auth";
const clientId = "district-web";
const proof = { issuer, subject: "teacher", clientId, sid: "login-a", issuedAt: 500 };
const request = (token: string) => new Request(origin + "/api/teacher/offerings", {
  headers: { cookie: "__Host-educateos-session=" + token },
});

describe("district browser sessions", () => {
  it("admits an explicitly linked person, checks the live grant, and refuses a reassigned link", async () => {
    await runInDurableObject(env.DISTRICT.getByName("browser-admission"), async (_, state) => {
      let linked: string | null = null;
      let allowed = true;
      let transferDuringGrant = false;
      const sessions = districtBrowserSessions(state.storage, { origin, clientId,
        principalFor: async () => linked, allowed: async () => {
          if (transferDuringGrant) linked = "prn_someone-else";
          return allowed;
        }, now: () => 501_000 });
      expect(await sessions.issue(proof)).toBeNull();
      linked = "prn_teacher";
      const cookie = (await sessions.issue(proof))!;
      expect(cookie).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(await sessions.verify(request(cookie))).toEqual({ issuer, subject: proof.subject, credential: "person" });
      allowed = false;
      expect(await sessions.verify(request(cookie))).toBeUndefined();
      allowed = true;
      transferDuringGrant = true;
      expect(await sessions.verify(request(cookie))).toBeUndefined();
      expect(await sessions.issue({ ...proof, issuer: "https://other.example/api/auth" })).toBeNull();
    });
  });
  it("honors the signed logout cutoff, preserves independent logins, and expires an idle session", async () => {
    await runInDurableObject(env.DISTRICT.getByName("browser-logout"), async (_, state) => {
      let now = 502_000;
      const sessions = districtBrowserSessions(state.storage, { origin, clientId,
        principalFor: async () => "prn_teacher", allowed: async () => true, now: () => now });
      const first = (await sessions.issue(proof))!;
      const second = (await sessions.issue({ ...proof, sid: "independent" }))!;
      const event = { issuer, clientId, subject: proof.subject, sid: proof.sid, eventTime: 501, jti: "event-1" };
      await sessions.backchannel(event);
      await sessions.backchannel(event);
      expect(await sessions.verify(request(first))).toBeUndefined();
      expect(await sessions.issue(proof)).toBeNull();
      expect(await sessions.verify(request(second))).toBeDefined();
      await sessions.revoke(second);
      expect(await sessions.verify(request(second))).toBeUndefined();
      const newer = (await sessions.issue({ ...proof, sid: "newer", issuedAt: 502 }))!;
      await sessions.backchannel({ issuer, clientId, subject: proof.subject, eventTime: 501, jti: "event-2" });
      expect(await sessions.verify(request(newer))).toBeDefined();
      now += 8 * 3_600_000;
      expect(await sessions.verify(request(newer))).toBeUndefined();
    });
  });
});

describe("browser admission on an existing staging district", () => {
  it("links the verified new subject to the original teacher and respects a later unlink", async () => {
    await runInDurableObject(env.DISTRICT.getByName("browser-admit-teacher"), async (_, state) => {
      const config = readDistrictWorkerConfig(JSON.stringify(stagingDistrictConfig({
        adminSubject: "existing-admin", teacherSubject: "shared-teacher", teacherEmail: "teacher@example.edu",
      })));
      const seed = config.directory;
      const { directory } = durableDistrictStores(state.storage, { ...seed, district: {
        ...seed.district, trustedIssuers: [...seed.district.trustedIssuers, issuer],
      } });
      const before = await directory.load();
      let calls = 0;
      const options: DistrictBrowserOptions = { origin, clientId, clientSecret: "test-client-secret-".repeat(3),
        auth: { fetch: async () => new Response(null, { status: 404 }) },
        access: { resolveAccess: async () => ({ allowed: true }) },
        provision: { provision: async input => {
          expect(input).toEqual({ externalId: "prn_staging-teacher", email: "teacher@example.edu" });
          calls++;
          return { sub: "dedicated-teacher" };
        } } };
      const admissions = config.browserAdmissions!;
      await admitDistrictBrowserPeople(options, directory, state.storage, admissions);
      const after = await directory.load();
      const teacher = after.snapshot.principals.find(p => p.id === admissions[0]!.principalId)!;
      expect(teacher.externalIdentities.map(link => [link.issuer, link.subject])).toEqual([
        ["https://nathan-stg.gmac.io/api/auth", "shared-teacher"], [issuer, "dedicated-teacher"],
      ]);
      expect(after.snapshot.enrollments).toEqual(before.snapshot.enrollments);
      expect(after.snapshot.roleAssignments).toEqual(before.snapshot.roleAssignments);
      const district = await startDistrict(state.storage, {
        config: JSON.stringify({ ...config, additionalTrustedIssuers: [issuer] }),
      }, { browser: options, importFetch: async () => new Response(null, { status: 404 }) });
      const received = districtBrowserSessions(state.storage, { origin, clientId,
        principalFor: async () => teacher.id, allowed: async () => true });
      const token = await received.issue({ issuer, clientId, subject: "dedicated-teacher", sid: "teacher-login", issuedAt: Math.floor(Date.now() / 1000) });
      const get = (path: string) => district.app.fetch(new Request(origin + path, {
        headers: { cookie: "__Host-educateos-session=" + token },
      }));
      const offerings = await get("/api/teacher/offerings");
      expect(offerings.status).toBe(200);
      const rows = await offerings.json();
      expect(rows).toHaveLength(1);
      expect(JSON.stringify(rows)).toContain("off_staging-bio-p1");
      expect((await get("/api/admin/sign-in")).status).toBe(403);
      await received.revoke(token!);
      expect((await get("/api/teacher/offerings")).status).toBe(401);
      await directory.commit(before.snapshot, after.version);
      await admitDistrictBrowserPeople(options, directory, state.storage, admissions);
      expect((await directory.load()).snapshot).toEqual(before.snapshot);
      expect(calls).toBe(1);
    });
  });
});
