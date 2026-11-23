// The district's durable stores against real Durable Object SQLite storage, for the paths the
// journeys in district.test.ts do not reach: refused commits store nothing, conflicts are detected
// in storage, and large content is split and reassembled.

import { env, evictDurableObject, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { NORTHFIELD, RIVERBEND } from "@educateos/fixtures";
import { DurableObjectAcademicStore } from "@educateos/academics/durable-object-store";
import {
  DurableObjectArtifactRecordStore,
  DurableObjectCompetencyAttainmentStore,
  DurableObjectBlobBucket,
  DurableObjectCourseContentStorage,
  DurableObjectDelegationStore,
  DISTRICT_TABLES,
  DurableObjectDiscussionStorage,
  DurableObjectQuizStorage,
  DurableObjectFundingAllocationStore,
  DurableObjectGuardianInvitationStore,
  DurableObjectGuardianRelationshipStore,
  DurableObjectGradebookStore,
  DurableObjectToolApprovalStore,
  DurableObjectWorkshopUserLinkStore,
} from "@educateos/district-app/durable-stores";

let objects = 0;
/** A district object no other test has touched, whose storage the tests use directly. */
const fresh = () => env.DISTRICT.getByName(`stores-${objects++}`);

/** A funding allocation revision, over `previousRevisionId` when there is one. */
const revision = (id: string, number: number, previousRevisionId?: string) => ({
  id,
  number,
  allocations: { fpl_courses: "1000" },
  actorPrincipalId: "prn_nf-district-admin",
  appliedAt: "2026-10-22T12:00:00.000Z",
  ...(previousRevisionId === undefined ? {} : { previousRevisionId }),
}) as never;

/** A queued `create_term` call. */
const action = (id: string, idempotencyKey = "a".repeat(64)) => ({
  id,
  tool: "create_term",
  input: { name: "Spring 2027" },
  subject: { principalId: "prn_nf-district-admin", districtId: "dst_northfield" },
  channel: "agent",
  correlationId: "corr-1",
  needs: "confirmation",
  idempotencyKey,
  createdAt: "2026-10-22T12:00:00.000Z",
  expiresAt: "2026-10-29T12:00:00.000Z",
  state: "pending",
}) as never;

describe("DurableObjectAcademicStore", () => {
  it("is seeded once, keeps its directory across a restart, and holds one district", async () => {
    const object = fresh();
    await runInDurableObject(object, async (_instance, state) => {
      const store = DurableObjectAcademicStore.open(state.storage, NORTHFIELD);
      const { version, snapshot } = await store.load();
      expect(version).toBe(0);
      await store.commit({ ...snapshot, terms: snapshot.terms.map((t) => ({ ...t, name: `${t.name} (renamed)` })) }, 0);
      await expect(store.commit(snapshot, 0)).rejects.toMatchObject({ code: "conflict" });
    });
    await evictDurableObject(object);
    await runInDurableObject(object, async (_instance, state) => {
      // A second open keeps what is stored rather than reseeding.
      const { version, snapshot } = await DurableObjectAcademicStore.open(state.storage, NORTHFIELD).load();
      expect(version).toBe(1);
      expect(snapshot.terms.every((t) => t.name.endsWith("(renamed)"))).toBe(true);
      expect(snapshot.enrollments).toEqual(NORTHFIELD.enrollments);
      expect(() => DurableObjectAcademicStore.open(state.storage, RIVERBEND)).toThrow(/another district/);
    });
  });

  it("refuses a directory row edited outside the store", async () => {
    await runInDurableObject(fresh(), async (_instance, state) => {
      const store = DurableObjectAcademicStore.open(state.storage, NORTHFIELD);
      state.storage.sql.exec("UPDATE academic_terms SET record_json = '{\"id\":\"nope\"}'");
      await expect(store.load()).rejects.toThrow(/unreadable at terms/);
    });
  });

  // SCHO-390: a load reuses the directory it last parsed while the stored version has not moved.
  describe("reusing a parsed directory", () => {
    const rename = (snapshot: typeof NORTHFIELD, suffix: string) => ({ ...snapshot, terms: snapshot.terms.map((t) => ({ ...t, name: `${t.name}${suffix}` })) });

    it("sees a commit at once, through the committing store or another over the same storage", async () => {
      await runInDurableObject(fresh(), async (_instance, state) => {
        const store = DurableObjectAcademicStore.open(state.storage, NORTHFIELD);
        const other = DurableObjectAcademicStore.open(state.storage, NORTHFIELD);
        const { snapshot } = await store.load();
        await other.load();
        await store.commit(rename(snapshot, " (a)"), 0);
        for (const s of [store, other]) {
          const loaded = await s.load();
          expect(loaded.version).toBe(1);
          expect(loaded.snapshot.terms.every((t) => t.name.endsWith(" (a)"))).toBe(true);
        }
        await other.commit(rename((await other.load()).snapshot, " (b)"), 1);
        expect((await store.load()).snapshot.terms.every((t) => t.name.endsWith(" (a) (b)"))).toBe(true);
      });
    });

    it("hands out copies, so a caller's edit never reaches the next load", async () => {
      await runInDurableObject(fresh(), async (_instance, state) => {
        const store = DurableObjectAcademicStore.open(state.storage, NORTHFIELD);
        const first = await store.load();
        first.snapshot.principals.length = 0;
        expect((await store.load()).snapshot.principals).toEqual(NORTHFIELD.principals);
      });
    });

    it("never serves a commit an enclosing transaction rolled back", async () => {
      await runInDurableObject(fresh(), async (_instance, state) => {
        const store = DurableObjectAcademicStore.open(state.storage, NORTHFIELD);
        const { snapshot } = await store.load();
        expect(() => state.storage.transactionSync(() => {
          void store.commit(rename(snapshot, " (rolled back)"), 0);
          // Loaded inside the transaction, so the rolled-back directory is parsed and kept.
          void store.load();
          throw new Error("roll back");
        })).toThrow("roll back");
        const after = await store.load();
        expect(after.version).toBe(0);
        expect(after.snapshot.terms).toEqual(NORTHFIELD.terms);
        // The same version number reached again by a real commit is that commit's directory.
        await store.commit(rename(snapshot, " (kept)"), 0);
        expect((await store.load()).snapshot.terms.every((t) => t.name.endsWith(" (kept)"))).toBe(true);
      });
    });

    it("reads a row changed outside the store once its writer moves the version, and only reads the head until then", async () => {
      await runInDurableObject(fresh(), async (_instance, state) => {
        const store = DurableObjectAcademicStore.open(state.storage, NORTHFIELD);
        await store.load();
        const sql = state.storage.sql;
        const exec = sql.exec.bind(sql);
        let rowsRead = 0;
        sql.exec = ((query: string, ...bindings: SqlStorageValue[]) => {
          const cursor = exec(query, ...bindings);
          const rows = cursor.toArray();
          rowsRead += cursor.rowsRead;
          return { toArray: () => rows } as never;
        }) as typeof sql.exec;
        try {
          await store.load();
        } finally {
          sql.exec = exec;
        }
        expect(rowsRead).toBe(1);
        const [term] = NORTHFIELD.terms;
        exec("UPDATE academic_terms SET record_json = ? WHERE id = ?", JSON.stringify({ ...term, name: "Renamed" }), term!.id);
        exec("UPDATE academic_directory SET version = version + 1 WHERE singleton = 1");
        expect((await store.load()).snapshot.terms.find((t) => t.id === term!.id)!.name).toBe("Renamed");
      });
    });
  });
});

describe("DurableObjectArtifactRecordStore", () => {
  it("commits only over the version it was planned against", async () => {
    await runInDurableObject(fresh(), async (_instance, state) => {
      const store = new DurableObjectArtifactRecordStore(state.storage);
      const { version, state: records } = await store.load();
      expect(version).toBe(0);
      await store.commit(records, 0);
      await expect(store.commit(records, 0)).rejects.toMatchObject({ code: "conflict" });
      expect((await store.load()).version).toBe(1);
    });
  });
});

describe("DurableObjectBlobBucket", () => {
  it("splits a large object into parts and reads back exactly its bytes", async () => {
    const object = fresh();
    const bytes = new Uint8Array(2.5 * 1024 * 1024).map((_, i) => i % 251);
    const hex = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)).toHex();
    await runInDurableObject(object, async (_instance, state) => {
      const bucket = new DurableObjectBlobBucket(state.storage);
      await bucket.put("sha256/large", bytes, { sha256: hex });
      await expect(bucket.put("sha256/wrong", bytes, { sha256: "0".repeat(64) })).rejects.toThrow(/do not match/);
      expect(Number(state.storage.sql.exec("SELECT COUNT(*) AS n FROM educateos_artifact_blob_parts WHERE key = 'sha256/large'").one().n)).toBe(3);
    });
    await evictDurableObject(object);
    await runInDurableObject(object, async (_instance, state) => {
      const bucket = new DurableObjectBlobBucket(state.storage);
      expect(await bucket.head("sha256/large")).toEqual({ size: bytes.byteLength });
      expect(new Uint8Array(await (await bucket.get("sha256/large"))!.arrayBuffer())).toEqual(bytes);
      expect(await bucket.get("sha256/wrong")).toBeNull();
      await bucket.put("other/x", new Uint8Array([1]));
      expect((await bucket.list({ prefix: "sha256/" })).objects.map((o) => o.key)).toEqual(["sha256/large"]);
      await bucket.delete("sha256/large");
      expect(await bucket.head("sha256/large")).toBeNull();
    });
  });
});

describe("DurableObjectFundingAllocationStore", () => {
  it("appends a revision only over the head the administrator saw", async () => {
    await runInDurableObject(fresh(), async (_instance, state) => {
      const store = new DurableObjectFundingAllocationStore(state.storage);
      await store.append(revision("far_one", 1), undefined);
      await expect(store.append(revision("far_two", 2), undefined)).rejects.toMatchObject({ code: "conflict" });
      await store.append(revision("far_two", 2, "far_one"), "far_one");
      expect((await store.list()).map((r) => r.id)).toEqual(["far_one", "far_two"]);
    });
  });
});

describe("DurableObjectWorkshopUserLinkStore", () => {
  it("atomically refuses duplicate accounts and principals, and keeps links across restart", async () => {
    const object = fresh();
    const link = {
      districtId: NORTHFIELD.district.id, workshopUser: "amara@example.com", principalId: "prn_nf-student-amara",
      confirmedBy: "prn_nf-district-admin", confirmedAt: "2026-10-29T12:00:00.000Z",
    } as never;
    await runInDurableObject(object, async (_instance, state) => {
      const first = new DurableObjectWorkshopUserLinkStore(state.storage);
      const second = new DurableObjectWorkshopUserLinkStore(state.storage);
      const results = await Promise.allSettled([first.add(link), second.add(link)]);
      expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
      expect(results.find((result) => result.status === "rejected")).toMatchObject({ reason: { code: "conflict" } });
      await expect(second.add({ ...link as object, workshopUser: "another@example.com" } as never)).rejects.toMatchObject({ code: "conflict" });
      await expect(second.add({ ...link as object, principalId: "prn_nf-morgan-lee" } as never)).rejects.toMatchObject({ code: "conflict" });
      expect(await first.list()).toEqual([link]);
    });
    await evictDurableObject(object);
    await runInDurableObject(object, async (_instance, state) => {
      expect(await new DurableObjectWorkshopUserLinkStore(state.storage).list()).toEqual([link]);
    });
  });

  it("refuses a link that does not match its schema, and stores nothing of it", async () => {
    await runInDurableObject(fresh(), async (_instance, state) => {
      const store = new DurableObjectWorkshopUserLinkStore(state.storage);
      await expect(store.add({ nope: true } as never)).rejects.toThrow();
      expect(await store.list()).toEqual([]);
    });
  });
});

describe("DurableObjectToolApprovalStore", () => {
  it("keeps a queued action, its pinned target and digest across a restart", async () => {
    const object = fresh();
    const pinned = {
      ...(action("apr_pinned") as object),
      target: { resource: { kind: "term", scope: { level: "district", districtId: "dst_northfield" }, classification: "district-internal" }, version: "3" },
      digest: "b".repeat(64),
    } as never;
    await runInDurableObject(object, async (_instance, state) => {
      expect(await new DurableObjectToolApprovalStore(state.storage).insertUnlessOpen(pinned)).toEqual(pinned);
    });
    await evictDurableObject(object);
    await runInDurableObject(object, async (_instance, state) => {
      expect(await new DurableObjectToolApprovalStore(state.storage).get("apr_pinned" as never)).toEqual(pinned);
    });
  });

  it("returns the open action for a repeated call, and lets one of two transitions win", async () => {
    await runInDurableObject(fresh(), async (_instance, state) => {
      const store = new DurableObjectToolApprovalStore(state.storage);
      const first = await store.insertUnlessOpen(action("apr_one"));
      expect(await store.insertUnlessOpen(action("apr_two"))).toEqual(first);
      const claimed = { ...(first as object), state: "claimed" } as never;
      expect(await store.transition("apr_one" as never, "pending", claimed)).toBe(true);
      expect(await store.transition("apr_one" as never, "pending", claimed)).toBe(false);
      // Once it is no longer open, the same call queues a new action.
      const declined = { ...(first as object), state: "declined" } as never;
      expect(await store.transition("apr_one" as never, "claimed", declined)).toBe(true);
      expect(await store.insertUnlessOpen(action("apr_two"))).toMatchObject({ id: "apr_two", state: "pending" });
      expect((await store.list()).map((a) => a.id)).toEqual(["apr_one", "apr_two"]);
    });
  });
});

describe("DurableObjectDelegationStore", () => {
  const delegation = {
    id: "dlg_7d0f6a52-3f43-4d55-9a3c-2f9f0d5b1c11",
    districtId: "dst_northfield",
    grantorPrincipalId: "prn_nf-morgan-lee",
    client: { issuer: "https://auth.northfield.example", clientId: "lesson-planner" },
    ceiling: {
      scope: { level: "offering", districtId: "dst_northfield", schoolId: "sch_nf-high", offeringId: "off_nf-bio-fall-p2" },
      actions: ["read", "list"],
      kinds: ["rubric"],
      classifications: ["course"],
    },
    issuedAt: "2026-10-21T09:00:00.000Z",
    expiresAt: "2026-10-22T09:00:00.000Z",
  } as const;

  it("keeps a delegation and its revocation in place across a restart", async () => {
    const object = fresh();
    const revoked = { ...delegation, revoked: { by: "prn_nf-district-admin", at: "2026-10-21T10:00:00.000Z" } };
    await runInDurableObject(object, async (_instance, state) => {
      const store = new DurableObjectDelegationStore(state.storage);
      await store.put(delegation as never);
      await store.put(revoked as never);
      expect(await store.list()).toEqual([revoked]);
    });
    await evictDurableObject(object);
    await runInDurableObject(object, async (_instance, state) => {
      const store = new DurableObjectDelegationStore(state.storage);
      expect(await store.get(delegation.id as never)).toEqual(revoked);
      expect(await store.get("dlg_00000000-0000-4000-8000-000000000000" as never)).toBeUndefined();
    });
  });

  it("refuses a delegation that does not match its schema, and stores nothing of it", async () => {
    await runInDurableObject(fresh(), async (_instance, state) => {
      const store = new DurableObjectDelegationStore(state.storage);
      await expect(store.put({ ...delegation, ceiling: { ...delegation.ceiling, classifications: ["personal-private"] } } as never)).rejects.toThrow();
      expect(await store.list()).toEqual([]);
    });
  });
});

describe("DurableObjectCourseContentStorage", () => {
  const outline = (revision: number, body: string) => ({
    offeringId: "off_nf-bio-fall-p2",
    revision,
    modules: [
      { id: "cmod_b", title: "Unit 2", published: false, items: [{ kind: "page", id: "cit_2", pageId: "cpg_z" }] },
      { id: "cmod_a", title: "Unit 1", published: true, items: [{ kind: "page", id: "cit_1", pageId: "cpg_a" }, { kind: "activity", id: "cit_3", activityId: "act_bio-cells" }] },
    ],
    pages: [{ id: "cpg_z", title: "Later", body }, { id: "cpg_a", title: "First", body: "# Hello" }],
    updated: { by: "prn_nf-morgan-lee", at: "2026-10-23T12:00:00.000Z" },
  }) as never;

  it("keeps modules and pages in order across a restart, and commits only over the revision it read", async () => {
    const object = fresh();
    // A page near the length limit, in characters that take three bytes each in UTF-8.
    const long = "\u2603".repeat(19_000);
    await runInDurableObject(object, async (_instance, state) => {
      const store = new DurableObjectCourseContentStorage(state.storage);
      expect(await store.load("off_nf-bio-fall-p2" as never)).toBeUndefined();
      await store.commit(outline(1, long), 0);
      await expect(store.commit(outline(2, "x"), 0)).rejects.toMatchObject({ code: "conflict" });
      await store.commit(outline(2, long), 1);
    });
    await evictDurableObject(object);
    await runInDurableObject(object, async (_instance, state) => {
      const stored = await new DurableObjectCourseContentStorage(state.storage).load("off_nf-bio-fall-p2" as never);
      expect(stored).toStrictEqual(outline(2, long));
      expect(await new DurableObjectCourseContentStorage(state.storage).load("off_nf-eng9-fall-p3" as never)).toBeUndefined();
    });
  });

  it("refuses an outline that does not match its schema, and stores nothing of it", async () => {
    await runInDurableObject(fresh(), async (_instance, state) => {
      const store = new DurableObjectCourseContentStorage(state.storage);
      await expect(store.commit({ ...(outline(1, "<script>x</script>") as object), revision: 1 } as never, 0)).rejects.toThrow();
      expect(await store.load("off_nf-bio-fall-p2" as never)).toBeUndefined();
    });
  });
});

// Guardians (ADR-0012, SCHO-188)

/** A guardian relationship of Amara's, in `status`. */
const relationship = (status: "pending" | "active", guardian = "prn_nf-guardian-gina") => ({
  id: "grl_gina-amara",
  districtId: "dst_northfield",
  guardianPrincipalId: guardian,
  studentPrincipalId: "prn_nf-student-amara",
  status,
  readableKinds: ["offering", "activity", "feedback", "official-grade", "announcement"],
  consent: "not-required",
  validFrom: "2026-10-22T12:00:00.000Z",
  created: { by: "prn_nf-district-admin", at: "2026-10-22T12:00:00.000Z" },
  ...(status === "active" ? { confirmed: { by: "prn_nf-district-admin", at: "2026-10-22T13:00:00.000Z" } } : {}),
}) as never;

/** The audit event of `change` on {@link relationship}. */
const event = (change: string, guardian = "prn_nf-guardian-gina") => ({
  districtId: "dst_northfield",
  actor: { principalId: "prn_nf-district-admin" },
  action: `guardian-relationship.${change}`,
  target: { relationshipId: "grl_gina-amara", guardianPrincipalId: guardian, studentPrincipalId: "prn_nf-student-amara" },
  at: "2026-10-22T13:00:00.000Z",
}) as never;

describe("DurableObjectGuardianRelationshipStore", () => {
  it("commits a change with its audit event only over the record it was planned against, and keeps both across a restart", async () => {
    const object = fresh();
    await runInDurableObject(object, async (_instance, state) => {
      const store = new DurableObjectGuardianRelationshipStore(state.storage);
      await store.commit(relationship("pending"), event("recorded"), undefined);
      // A second "first" commit, and one planned against a record that has since changed, are refused.
      await expect(store.commit(relationship("pending"), event("recorded"), undefined)).rejects.toMatchObject({ code: "conflict" });
      await store.commit(relationship("active"), event("confirmed"), relationship("pending"));
      await expect(store.commit(relationship("active"), event("confirmed"), relationship("pending"))).rejects.toMatchObject({ code: "conflict" });
      // An event that names another relationship is refused before anything is written.
      await expect(store.commit(relationship("active"), event("revoked", "prn_nf-guardian-gus"), relationship("active"))).rejects.toThrow();
      // The history is append-only in storage, whatever writes to it.
      expect(() => state.storage.sql.exec(`DELETE FROM ${DISTRICT_TABLES.guardianRelationshipEvents}`)).toThrow(/append-only/);
    });
    await evictDurableObject(object);
    await runInDurableObject(object, async (_instance, state) => {
      const store = new DurableObjectGuardianRelationshipStore(state.storage);
      expect(await store.get("grl_gina-amara" as never)).toMatchObject({ status: "active" });
      expect((await store.listForGuardian("prn_nf-guardian-gina" as never)).map((r) => r.id)).toEqual(["grl_gina-amara"]);
      expect((await store.listForStudent("prn_nf-student-amara" as never)).map((r) => r.id)).toEqual(["grl_gina-amara"]);
      expect(await store.listForGuardian("prn_nf-guardian-gus" as never)).toEqual([]);
      expect((await store.history("grl_gina-amara" as never)).map((e) => e.action)).toEqual(["guardian-relationship.recorded", "guardian-relationship.confirmed"]);
    });
  });

  it("refuses to decide on a stored relationship that no longer matches its schema", async () => {
    await runInDurableObject(fresh(), async (_instance, state) => {
      const store = new DurableObjectGuardianRelationshipStore(state.storage);
      await store.commit(relationship("pending"), event("recorded"), undefined);
      state.storage.sql.exec(`UPDATE ${DISTRICT_TABLES.guardianRelationships} SET relationship_json = ?`, JSON.stringify({ status: "active" }));
      await expect(store.listForGuardian("prn_nf-guardian-gina" as never)).rejects.toThrow(/schema/);
    });
  });
});

describe("DurableObjectGuardianInvitationStore", () => {
  const invitation = {
    id: "gin_00000000-0000-4000-8000-000000000001",
    districtId: "dst_northfield",
    studentPrincipalId: "prn_nf-student-amara",
    relationshipId: "grl_gina-amara",
    reservedGuardianPrincipalId: "prn_g-gina",
    guardianDisplayName: "Gina Okafor",
    tokenDigest: "a".repeat(64),
    created: { by: "prn_nf-district-admin", at: "2026-10-22T12:00:00.000Z" },
    expiresAt: "2026-10-29T12:00:00.000Z",
  } as never;
  const redemption = { at: "2026-10-23T12:00:00.000Z", outcome: "awaiting-approval", guardianPrincipalId: "prn_g-gina", requestId: "idr_one" } as never;

  it("is found by its token's digest, and claimed exactly once, across a restart", async () => {
    const object = fresh();
    await runInDurableObject(object, async (_instance, state) => {
      const store = new DurableObjectGuardianInvitationStore(state.storage);
      await store.add(invitation);
      await expect(store.add(invitation)).rejects.toThrow();
      expect(await store.claim((invitation as { id: never }).id, redemption)).toBe(true);
    });
    await evictDurableObject(object);
    await runInDurableObject(object, async (_instance, state) => {
      const store = new DurableObjectGuardianInvitationStore(state.storage);
      expect(await store.claim((invitation as { id: never }).id, redemption)).toBe(false);
      expect(await store.claim("gin_00000000-0000-4000-8000-000000000002" as never, redemption)).toBe(false);
      expect(await store.findByTokenDigest("a".repeat(64))).toMatchObject({ redeemed: { outcome: "awaiting-approval", requestId: "idr_one" } });
      expect(await store.findByTokenDigest("b".repeat(64))).toBeUndefined();
      expect((await store.listForStudent("prn_nf-student-amara" as never)).map((i) => i.id)).toEqual([(invitation as { id: string }).id]);
    });
  });
});

// Gradebook (SCHO-187)
describe("DurableObjectGradebookStore", () => {
  const BIO = "off_nf-bio-fall-p2" as never;
  const settings = (weight: number) => ({
    weighting: "group-weights",
    calculation: "points",
    missing: "zero",
    groups: [{ id: "grp_labs", name: "Labs", weight, dropLowest: 1, assignmentIds: ["asg_lab-1", "asg_lab-2"] }],
    scale: [{ letter: "A", minPercent: 90 }, { letter: "F", minPercent: 0 }],
  }) as never;
  const updated = { by: "prn_nf-morgan-lee", at: "2026-10-23T12:00:00.000Z" } as never;
  const marker = (assignmentId: string, studentPrincipalId: string, kind: string) =>
    ({ assignmentId, studentPrincipalId, marker: kind, setBy: "prn_nf-morgan-lee", setAt: "2026-10-23T12:00:00.000Z" }) as never;

  it("keeps settings and markers across a restart, and saves settings only over the revision read", async () => {
    const object = fresh();
    await runInDurableObject(object, async (_instance, state) => {
      const store = new DurableObjectGradebookStore(state.storage);
      expect(await store.load(BIO)).toStrictEqual({ revision: 0, markers: [] });
      expect(await store.saveSettings(BIO, settings(60), updated, 0)).toBe(1);
      await expect(store.saveSettings(BIO, settings(70), updated, 0)).rejects.toMatchObject({ code: "conflict" });
      expect(await store.saveSettings(BIO, settings(80), updated, 1)).toBe(2);
      await store.setMarker(BIO, "asg_lab-2" as never, "prn_nf-student-amara" as never, marker("asg_lab-2", "prn_nf-student-amara", "late"));
      await store.setMarker(BIO, "asg_lab-1" as never, "prn_nf-student-elena" as never, marker("asg_lab-1", "prn_nf-student-elena", "excused"));
      // A second marker on a cell replaces the first; clearing removes it.
      await store.setMarker(BIO, "asg_lab-2" as never, "prn_nf-student-amara" as never, marker("asg_lab-2", "prn_nf-student-amara", "missing"));
      await store.setMarker(BIO, "asg_lab-1" as never, "prn_nf-student-elena" as never, undefined);
    });
    await evictDurableObject(object);
    await runInDurableObject(object, async (_instance, state) => {
      const store = new DurableObjectGradebookStore(state.storage);
      expect(await store.load(BIO)).toStrictEqual({ revision: 2, settings: settings(80), updated, markers: [marker("asg_lab-2", "prn_nf-student-amara", "missing")] });
      expect(await store.load("off_nf-eng9-fall-p3" as never)).toStrictEqual({ revision: 0, markers: [] });
    });
  });

  it("refuses settings that do not match their schema and a marker for another cell, storing nothing", async () => {
    await runInDurableObject(fresh(), async (_instance, state) => {
      const store = new DurableObjectGradebookStore(state.storage);
      await expect(store.saveSettings(BIO, { ...(settings(50) as object), scale: [] } as never, updated, 0)).rejects.toThrow();
      await expect(store.setMarker(BIO, "asg_lab-1" as never, "prn_nf-student-amara" as never, marker("asg_lab-2", "prn_nf-student-amara", "late"))).rejects.toMatchObject({ code: "validation-failed" });
      expect(await store.load(BIO)).toStrictEqual({ revision: 0, markers: [] });
    });
  });
});

// Discussions (SCHO-190).
describe("DurableObjectDiscussionStorage", () => {
  const BIO = "off_nf-bio-fall-p2" as never;
  const at = "2026-10-23T12:00:00.000Z";
  const topic = (id: string, title = "Is a virus alive?") => ({
    id, offeringId: BIO, title, prompt: "Argue **one** side.", locked: false, pinned: false, settings: { allowReplies: true },
    createdBy: "prn_nf-morgan-lee", createdAt: at, updatedAt: at,
  });
  const post = (id: string, topicId: string, body: string, parentId?: string) => ({
    id, offeringId: BIO, topicId, ...(parentId === undefined ? {} : { parentId }), authorId: "prn_nf-student-amara", authorRole: "student",
    body, status: "visible", flags: [], createdAt: at,
  });
  const event = (id: string, action: string) => ({ id, action, by: "prn_nf-morgan-lee", at });
  const write = (revision: number, parts: Record<string, unknown>) =>
    ({ revision, settings: { premoderation: false }, topics: [], deletedTopicIds: [], posts: [], moderation: [], ...parts }) as never;

  it("keeps topics, posts and the moderation trail across a restart, writing only what changed", async () => {
    const object = fresh();
    // A post at the length limit, in characters that take three bytes each in UTF-8.
    const long = "\u2603".repeat(10_000);
    await runInDurableObject(object, async (_instance, state) => {
      const store = new DurableObjectDiscussionStorage(state.storage);
      expect(await store.load(BIO)).toBeUndefined();
      await store.commit(BIO, write(1, { topics: [topic("dtp_a"), topic("dtp_b", "Lab")], posts: [post("dps_1", "dtp_a", long)] }), 0);
      await expect(store.commit(BIO, write(2, {}), 0)).rejects.toMatchObject({ code: "conflict" });
      await store.commit(BIO, write(2, {
        settings: { premoderation: true },
        posts: [{ ...post("dps_1", "dtp_a", long), status: "hidden" }, post("dps_2", "dtp_a", "Reply", "dps_1"), post("dps_3", "dtp_b", "Lab post")],
        moderation: [event("dme_1", "hide"), event("dme_2", "premoderation-on")],
      }), 1);
      await store.commit(BIO, write(3, { settings: { premoderation: true }, deletedTopicIds: ["dtp_b"], moderation: [event("dme_3", "lock")] }), 2);
    });
    await evictDurableObject(object);
    await runInDurableObject(object, async (_instance, state) => {
      const board = await new DurableObjectDiscussionStorage(state.storage).load(BIO);
      expect(board).toMatchObject({ revision: 3, settings: { premoderation: true }, topics: [{ id: "dtp_a" }] });
      expect(board!.posts.map((p) => [p.id, p.status, p.parentId])).toStrictEqual([["dps_1", "hidden", undefined], ["dps_2", "visible", "dps_1"]]);
      expect(board!.posts[0]!.body).toBe(long);
      expect(board!.moderation.map((e) => e.id)).toStrictEqual(["dme_1", "dme_2", "dme_3"]);
      expect(await new DurableObjectDiscussionStorage(state.storage).load("off_nf-eng9-fall-p3" as never)).toBeUndefined();
    });
  });

  it("refuses a post that does not match its schema or names another offering, and stores nothing of the write", async () => {
    await runInDurableObject(fresh(), async (_instance, state) => {
      const store = new DurableObjectDiscussionStorage(state.storage);
      await expect(store.commit(BIO, write(1, { topics: [topic("dtp_a")], posts: [post("dps_1", "dtp_a", "<script>x</script>")] }), 0)).rejects.toThrow();
      await expect(store.commit(BIO, write(1, { posts: [{ ...post("dps_1", "dtp_a", "Hi"), offeringId: "off_nf-eng9-fall-p3" }] }), 0)).rejects.toThrow();
      expect(await store.load(BIO)).toBeUndefined();
    });
  });

  it("refuses to read a board whose stored rows were tampered with", async () => {
    await runInDurableObject(fresh(), async (_instance, state) => {
      const store = new DurableObjectDiscussionStorage(state.storage);
      await store.commit(BIO, write(1, { topics: [topic("dtp_a")], posts: [post("dps_1", "dtp_a", "Hi")] }), 0);
      state.storage.sql.exec("UPDATE educateos_discussion_posts SET post_json = ?", JSON.stringify({ ...post("dps_1", "dtp_a", "Hi"), status: "public" }));
      await expect(store.load(BIO)).rejects.toThrow(/do not match|does not match/);
    });
  });
});

// Quizzes (SCHO-191)
describe("DurableObjectQuizStorage", () => {
  const BIO = "off_nf-bio-fall-p2" as never;
  const at = "2026-10-23T12:00:00.000Z";
  const quiz = (id: string, title = "Cells quiz") => ({
    id, offeringId: BIO, title, description: "", status: "draft",
    items: [{ id: "qzi_tf", type: "true-false", prompt: "Viruses are cells.", points: 1, correct: false }],
    settings: { attemptsAllowed: 2, shuffleQuestions: true, shuffleChoices: false, showAnswers: "after-release", scorePolicy: "best" },
    createdBy: "prn_nf-morgan-lee", createdAt: at, updatedAt: at,
  });
  const attempt = (id: string, quizId: string, essay = "") => ({
    id, quizId, offeringId: BIO, studentId: "prn_nf-student-amara", number: 1, seed: "0123456789abcdef", startedAt: at,
    answers: essay === "" ? [] : [{ itemId: "qzi_essay", response: { type: "essay", text: essay } }], status: "in-progress",
  });
  const release = (id: string, quizId: string) => ({ id, quizId, by: "prn_nf-morgan-lee", at, grades: [] });
  const write = (revision: number, parts: Record<string, unknown>) =>
    ({ revision, quizzes: [], deletedQuizIds: [], attempts: [], releases: [], ...parts }) as never;

  it("keeps quizzes, attempts and releases across a restart, writing only what changed", async () => {
    const object = fresh();
    // An essay at the length limit, in characters that take three bytes each in UTF-8.
    const long = "\u2603".repeat(20_000);
    await runInDurableObject(object, async (_instance, state) => {
      const store = new DurableObjectQuizStorage(state.storage);
      expect(await store.load(BIO)).toBeUndefined();
      await store.commit(BIO, write(1, { quizzes: [quiz("qz_a"), quiz("qz_b", "Spare")], attempts: [attempt("qza_1", "qz_a", long)] }), 0);
      await expect(store.commit(BIO, write(2, {}), 0)).rejects.toMatchObject({ code: "conflict" });
      await store.commit(BIO, write(2, {
        quizzes: [{ ...quiz("qz_a"), status: "published" }],
        attempts: [{ ...attempt("qza_1", "qz_a", long), status: "submitted", submittedAt: at }, attempt("qza_2", "qz_a")],
        releases: [release("qzr_1", "qz_a")],
      }), 1);
      // A quiz with attempts is never deleted, whatever the service asked.
      await expect(store.commit(BIO, write(3, { deletedQuizIds: ["qz_a"] }), 2)).rejects.toMatchObject({ code: "conflict" });
      await store.commit(BIO, write(3, { deletedQuizIds: ["qz_b"], releases: [release("qzr_2", "qz_a")] }), 2);
    });
    await evictDurableObject(object);
    await runInDurableObject(object, async (_instance, state) => {
      const book = await new DurableObjectQuizStorage(state.storage).load(BIO);
      expect(book).toMatchObject({ revision: 3, quizzes: [{ id: "qz_a", status: "published" }] });
      expect(book!.attempts.map((a) => [a.id, a.status])).toStrictEqual([["qza_1", "submitted"], ["qza_2", "in-progress"]]);
      expect(book!.attempts[0]!.answers[0]!.response).toStrictEqual({ type: "essay", text: long });
      expect(book!.releases.map((r) => r.id)).toStrictEqual(["qzr_1", "qzr_2"]);
      expect(await new DurableObjectQuizStorage(state.storage).load("off_nf-eng9-fall-p3" as never)).toBeUndefined();
    });
  });

  it("keeps students' accommodations, replacing and clearing them, and loads a book stored before they existed (SCHO-383)", async () => {
    const object = fresh();
    const accommodation = (quizId: string, studentId: string, extendedTime: number | "unlimited") => ({ quizId, studentId, extendedTime, setBy: "prn_nf-morgan-lee", setAt: at });
    await runInDurableObject(object, async (_instance, state) => {
      const store = new DurableObjectQuizStorage(state.storage);
      await store.commit(BIO, write(1, { quizzes: [quiz("qz_a"), quiz("qz_b")] }), 0);
      // A district Durable Object from before SCHO-383 has no accommodations table.
      state.storage.sql.exec("DROP TABLE educateos_quiz_accommodations");
    });
    await evictDurableObject(object);
    await runInDurableObject(object, async (_instance, state) => {
      const store = new DurableObjectQuizStorage(state.storage);
      expect((await store.load(BIO))!.accommodations).toStrictEqual([]);
      await store.commit(BIO, write(2, { accommodations: [accommodation("qz_a", "prn_nf-student-amara", 1.5), accommodation("qz_a", "prn_nf-student-elena", 2), accommodation("qz_b", "prn_nf-student-amara", "unlimited")] }), 1);
      await store.commit(BIO, write(3, { accommodations: [accommodation("qz_a", "prn_nf-student-amara", 2)], clearedAccommodations: [{ quizId: "qz_a", studentId: "prn_nf-student-elena" }] }), 2);
      // Deleting a quiz deletes its accommodations; an invalid one is refused whole.
      await store.commit(BIO, write(4, { deletedQuizIds: ["qz_b"] }), 3);
      await expect(store.commit(BIO, write(5, { accommodations: [accommodation("qz_a", "prn_nf-student-amara", 9)] }), 4)).rejects.toThrow();
    });
    await evictDurableObject(object);
    await runInDurableObject(object, async (_instance, state) => {
      const book = await new DurableObjectQuizStorage(state.storage).load(BIO);
      expect(book!.revision).toBe(4);
      expect(book!.accommodations.map((a) => [a.quizId, a.studentId, a.extendedTime])).toStrictEqual([["qz_a", "prn_nf-student-amara", 2]]);
    });
  });

  it("refuses a record that does not match its schema or names another offering, and stores nothing of the write", async () => {
    await runInDurableObject(fresh(), async (_instance, state) => {
      const store = new DurableObjectQuizStorage(state.storage);
      await expect(store.commit(BIO, write(1, { quizzes: [{ ...quiz("qz_a"), items: [{ id: "qzi_s", type: "short-answer", prompt: "x", points: 1, acceptedAnswers: [], pattern: "(a+)+" }] }] }), 0)).rejects.toThrow();
      await expect(store.commit(BIO, write(1, { attempts: [{ ...attempt("qza_1", "qz_a"), offeringId: "off_nf-eng9-fall-p3" }] }), 0)).rejects.toThrow();
      expect(await store.load(BIO)).toBeUndefined();
    });
  });

  it("refuses to read a book whose stored rows were tampered with", async () => {
    await runInDurableObject(fresh(), async (_instance, state) => {
      const store = new DurableObjectQuizStorage(state.storage);
      await store.commit(BIO, write(1, { quizzes: [quiz("qz_a")], attempts: [attempt("qza_1", "qz_a")] }), 0);
      state.storage.sql.exec("UPDATE educateos_quiz_attempts SET attempt_json = ?", JSON.stringify({ ...attempt("qza_1", "qz_a"), status: "graded" }));
      await expect(store.load(BIO)).rejects.toThrow(/do not match|does not match/);
    });
  });
});

describe("DurableObjectCompetencyAttainmentStore (ADR-0009 A2)", () => {
  const record = (id: string, revision: number, status: "suggested" | "approved" | "withdrawn") => ({
    id, revision, offeringId: "off_nf-eng9-fall-p3", studentPrincipalId: "prn_nf-student-amara",
    competency: { frameworkKey: "ccss-ela", competencyUri: "urn:educateos:catalog:ccss-ela:W.9-10.1", code: "W.9-10.1", statement: "Write arguments." },
    evidenceSubmissionIds: [], status,
    proposed: { by: "prn_nf-teacher-chen", at: "2026-10-22T12:00:00.000Z", channel: "http" },
    ...(status === "suggested" ? {} : { approved: { by: "prn_nf-teacher-rivera", at: "2026-10-22T13:00:00.000Z" } }),
    ...(status === "withdrawn" ? { withdrawn: { by: "prn_nf-teacher-rivera", at: "2026-10-22T14:00:00.000Z" } } : {}),
  }) as never;
  const ID = "6f0e3a4a-0c1e-4c3b-9a55-1d0c2f3b4a5d";

  it("keeps each record under its revision, refuses a stale commit, and lists by class and student", async () => {
    const object = fresh();
    await runInDurableObject(object, async (_instance, state) => {
      const store = new DurableObjectCompetencyAttainmentStore(state.storage);
      await store.commit(record(ID, 1, "suggested"), 0);
      await expect(store.commit(record(ID, 1, "suggested"), 0)).rejects.toMatchObject({ code: "conflict" });
      await store.commit(record(ID, 2, "approved"), 1);
      await expect(store.commit(record(ID, 3, "withdrawn"), 1)).rejects.toMatchObject({ code: "conflict" });
    });
    await evictDurableObject(object);
    await runInDurableObject(object, async (_instance, state) => {
      const store = new DurableObjectCompetencyAttainmentStore(state.storage);
      expect(await store.get(ID)).toMatchObject({ revision: 2, status: "approved" });
      expect((await store.listForOffering("off_nf-eng9-fall-p3" as never)).map((r) => r.id)).toEqual([ID]);
      expect((await store.listForStudent("prn_nf-student-amara" as never)).map((r) => r.status)).toEqual(["approved"]);
      expect(await store.listForStudent("prn_nf-student-elena" as never)).toEqual([]);
    });
  });
});
