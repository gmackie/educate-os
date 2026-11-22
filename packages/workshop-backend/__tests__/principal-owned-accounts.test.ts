// Accounts that act as one principal (VendorDescription.accountOwner), such as the EducateOS School
// account. Where a principal resolver signs people in, the Workshop provisions one for each user
// with the resolver's single-use ticket for that user's own principal, read from storage; the
// vendor alone redeems it. Where none does, the vendor is an ordinary connected one: nothing is
// provisioned, and its connect flow offers it. Real user Durable Objects in workerd; the vendor,
// its accounts and the resolver are synthetic.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import type { VendorDescription } from "@gadgets/workshop-shared/gatekeeper";
import type { AccountOwnerTicket } from "@gadgets/workshop-shared/principal-resolver";
import type { UserDurableObject } from "../src/user.js";
import { serializeAdminConfig } from "../src/admin-config.js";
import { DEFAULT_ADMIN_CONFIG, type AdminConfig } from "../src/storage-schema/admin-settings-storage.js";

declare module "cloudflare:workers" {
  interface ProvidedEnv {
    TEST_USER: DurableObjectNamespace<UserDurableObject>;
  }
}

const VENDOR = "school";

/** What the synthetic deployment did: tickets issued, and the tickets accounts were created with. */
let issued: { principalId: string; vendorId: string }[] = [];
let created: (string | undefined)[] = [];
let refuseTickets = false;

const resolver = {
  async issueAccountOwnerTicket(principalId: string, vendorId: string): Promise<AccountOwnerTicket> {
    issued.push({ principalId, vendorId });
    return refuseTickets ? { outcome: "refused" } : { outcome: "issued", ticket: `ticket-for-${principalId}` };
  },
};

const description: VendorDescription = {
  displayName: "School", url: "https://school.example/", autoProvisionsAccount: true, accountOwner: "principal",
};

function adminConfig(config: Partial<AdminConfig>): KVNamespace {
  return { get: async () => serializeAdminConfig({ ...DEFAULT_ADMIN_CONFIG, ...config }) } as unknown as KVNamespace;
}

type Internals = {
  env: Cloudflare.Env;
  vendors: Map<string, unknown>;
  ctx: DurableObjectState & {
    exports: { FakeGatekeeperAccount(options: { props: { name: string; providesUi?: boolean } }): Fetcher };
  };
  storage: { connectedAccounts: { put(record: unknown): void }; nextAccountId: { get(): number; put(id: number): void } };
};

let counter = 0;

/** A principal-keyed user, signed in as the resolver's sign-in records it, with the school vendor bound. */
async function principalUser(options: { resolver: boolean; mode?: "enabled" | "optional" }) {
  let principalId = `prn_owned-${++counter}`;
  let name = `principal:${principalId}`;
  let user = env.TEST_USER.getByName(name);
  await user.authenticateFromCfAccess(name, true, "Teacher", name);
  await runInDurableObject(user, (instance: UserDurableObject) => {
    let internals = instance as unknown as Internals;
    // Each user gets its own env, so the bindings below are this test's alone.
    internals.env = {
      ...internals.env,
      BLUEPRINTS: adminConfig({ ambientGatekeeperModes: { [VENDOR]: options.mode ?? "enabled" } }),
      PRINCIPAL_RESOLVER: options.resolver ? resolver : undefined,
    } as Cloudflare.Env;
    internals.vendors = new Map([[VENDOR, {
      describe: async () => description,
      getSupportedResources: async () => [],
      createAccount: async (ticket?: string) => {
        created.push(ticket);
        return internals.ctx.exports.FakeGatekeeperAccount({ props: { name: `school-${ticket}`, providesUi: true } });
      },
    }]]);
  });
  return { principalId, user };
}

/** Opts the user into the vendor, inside its object so a refusal stays there. Returns why it was refused. */
async function provision(user: DurableObjectStub<UserDurableObject>): Promise<string> {
  return runInDurableObject(user, async (instance: UserDurableObject) => {
    try {
      await instance.provisionAmbientAccount(VENDOR);
      return "added";
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  });
}

beforeEach(() => {
  issued = [];
  created = [];
  refuseTickets = false;
});

afterEach(() => { refuseTickets = false; });

describe("accounts owned by a principal", () => {
  it("are provisioned for the signed-in principal, with the resolver's ticket for them", async () => {
    let { principalId, user } = await principalUser({ resolver: true });
    let accounts = await user.listProvidedAccounts();
    expect(accounts).toHaveLength(1);
    expect(accounts[0]).toMatchObject({ vendorId: VENDOR });
    expect(issued).toStrictEqual([{ principalId, vendorId: VENDOR }]);
    expect(created).toStrictEqual([`ticket-for-${principalId}`]);

    // Once: a later listing finds it rather than minting another.
    await user.listProvidedAccounts();
    expect(created).toHaveLength(1);
  });

  it("are offered to opt into where the admin leaves them optional, and added with a ticket", async () => {
    let { principalId, user } = await principalUser({ resolver: true, mode: "optional" });
    expect(await user.listProvidedAccounts()).toStrictEqual([]);
    expect((await user.listAddableGatekeepers()).map(vendor => vendor.id)).toStrictEqual([VENDOR]);
    await user.provisionAmbientAccount(VENDOR);
    expect(created).toStrictEqual([`ticket-for-${principalId}`]);
  });

  it("are not created when the resolver refuses the ticket", async () => {
    refuseTickets = true;
    let { user } = await principalUser({ resolver: true });
    expect(await user.listProvidedAccounts()).toStrictEqual([]);
    expect(created).toStrictEqual([]);
    await expect(provision(user)).resolves.toMatch(/did not vouch/);
  });

  it("are not duplicated for a user who already connected one", async () => {
    let { user } = await principalUser({ resolver: true });
    await runInDurableObject(user, (instance: UserDurableObject) => {
      let internals = instance as unknown as Internals;
      let id = internals.storage.nextAccountId.get();
      internals.storage.nextAccountId.put(id + 1);
      internals.storage.connectedAccounts.put({
        id, vendorId: VENDOR, autoProvisioned: false,
        account: internals.ctx.exports.FakeGatekeeperAccount({ props: { name: "connected" } }),
        description: { displayName: "connected" },
      });
    });
    await user.listProvidedAccounts();
    expect(created).toStrictEqual([]);
  });

  it("are only connected where no principal resolver signs people in", async () => {
    let { user } = await principalUser({ resolver: false });
    expect(await user.listProvidedAccounts()).toStrictEqual([]);
    expect(await user.listAddableGatekeepers()).toStrictEqual([]);
    await expect(provision(user)).resolves.toMatch(/can't be added this way/);
    // Offered through its connect flow instead, described as a connected vendor.
    let offered = (await user.listGatekeeperVendors()).find(vendor => vendor.id === VENDOR);
    expect(offered?.description).not.toHaveProperty("autoProvisionsAccount");
    expect(offered?.description).toMatchObject({ displayName: "School", accountOwner: "principal" });
    expect(issued).toStrictEqual([]);
    expect(created).toStrictEqual([]);
  });
});
