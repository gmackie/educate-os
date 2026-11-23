import { describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import type { OverseerDurableObject } from "../src/overseer.js";
import {
  issueUserAssertion, serveUserAssertionJwks, userAssertionAudiences,
} from "../src/user-assertion.js";
import { USER_ASSERTION_JWT_TYPE } from "@gadgets/workshop-shared/gatekeeper";

declare module "cloudflare:workers" {
  interface ProvidedEnv {
    TEST_OVERSEER: DurableObjectNamespace<OverseerDurableObject>;
  }
}

const OWNER = "a".repeat(64);

async function newSigningKey(): Promise<string> {
  let pair = await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]) as CryptoKeyPair;
  let pkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey) as ArrayBuffer);
  return btoa(String.fromCharCode(...pkcs8));
}

const signingKey = await newSigningKey();
const configured = {
  PUBLIC_BASE_URL: "https://district.example/",
  PUBLIC_BASE_PATH: "/ai",
  USER_ASSERTION_SIGNING_KEY: signingKey,
  USER_ASSERTION_AUDIENCES: " MCP , mcp_portal,",
};

const decode = (part: string) => JSON.parse(
    atob(part.replaceAll("-", "+").replaceAll("_", "/")));
const bytes = (part: string) => Uint8Array.from(
    atob(part.replaceAll("-", "+").replaceAll("_", "/")), c => c.charCodeAt(0));

// What a verifier does: find the key by `kid` in the published JWKS and check the signature.
async function verify(token: string, jwksEnv: Parameters<typeof serveUserAssertionJwks>[0]) {
  let [header, payload, signature] = token.split(".");
  let { keys } = await (await serveUserAssertionJwks(jwksEnv)).json() as { keys: JsonWebKey[] };
  let jwk = keys.find(key => (key as { kid?: string }).kid === decode(header!).kid);
  if (!jwk) return false;
  let key = await crypto.subtle.importKey(
      "jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  return crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, bytes(signature!),
      new TextEncoder().encode(`${header}.${payload}`));
}

describe("user assertions", () => {
  it("names the user to the vendor in a short-lived ES256 JWS the published key verifies", async () => {
    let before = Math.floor(Date.now() / 1000);
    let token = (await issueUserAssertion(configured, OWNER, "MCP"))!;
    let [header, payload] = token.split(".");
    expect(decode(header!)).toEqual({ alg: "ES256", typ: USER_ASSERTION_JWT_TYPE, kid: expect.any(String) });
    let claims = decode(payload!);
    expect(Object.keys(claims).toSorted()).toEqual(["aud", "exp", "iat", "iss", "jti", "sub"]);
    expect(claims).toMatchObject({ iss: "https://district.example/ai", sub: OWNER, aud: "mcp" });
    expect(claims.iat).toBeGreaterThanOrEqual(before);
    expect(claims.exp - claims.iat).toBe(60);
    expect(await verify(token, configured)).toBe(true);
    // A different deployment's key does not verify it.
    expect(await verify(token, { ...configured, USER_ASSERTION_SIGNING_KEY: await newSigningKey() }))
        .toBe(false);
    let again = (await issueUserAssertion(configured, OWNER, "mcp"))!;
    expect(decode(again.split(".")[1]!).jti).not.toBe(claims.jti);
  });

  it("is issued only to listed vendors, and only with a key", async () => {
    expect(await issueUserAssertion(configured, OWNER, "github")).toBeNull();
    expect(await issueUserAssertion(
        { ...configured, USER_ASSERTION_SIGNING_KEY: undefined }, OWNER, "mcp")).toBeNull();
    expect(await issueUserAssertion(
        { ...configured, USER_ASSERTION_AUDIENCES: undefined }, OWNER, "mcp")).toBeNull();
    expect([...userAssertionAudiences(configured)]).toEqual(["mcp", "mcp_portal"]);
  });

  it("refuses rather than naming no one when misconfigured", async () => {
    await expect(issueUserAssertion(
        { ...configured, USER_ASSERTION_SIGNING_KEY: "bm90IGEga2V5" }, OWNER, "mcp")).rejects.toThrow();
    await expect(issueUserAssertion(
        { ...configured, PUBLIC_BASE_URL: undefined }, OWNER, "mcp")).rejects.toThrow("PUBLIC_BASE_URL");
    await expect(issueUserAssertion(configured, "owner@example.com", "mcp")).rejects.toThrow();
  });

  it("publishes only the public key", async () => {
    let response = await serveUserAssertionJwks(configured);
    let { keys } = await response.json() as { keys: Record<string, unknown>[] };
    expect(keys).toHaveLength(1);
    expect(keys[0]).not.toHaveProperty("d");
    expect(keys[0]).toMatchObject({ kty: "EC", crv: "P-256", alg: "ES256", use: "sig" });
    expect(await (await serveUserAssertionJwks({})).json()).toEqual({ keys: [] });
    let broken = await serveUserAssertionJwks({ USER_ASSERTION_SIGNING_KEY: "bm90IGEga2V5" });
    expect(broken.status).toBe(503);
    expect(await broken.text()).not.toContain("bm90");
  });
});

let nextId = 0;
async function withWorkspace(fn: (impl: any) => Promise<void>) {
  const stub = env.TEST_OVERSEER.getByName(`user-assertion-${++nextId}`);
  await runInDurableObject(stub, async (instance: OverseerDurableObject) => {
    const impl = (instance as unknown as {impl: any}).impl;
    impl.ownerId = OWNER;
    impl.env = { ...impl.env, ...configured };
    impl.storage.gatekeepers.put({id: 2, class: {}, creationSpec: {type: "gatekeeper", vendorId: "mcp",
      typeUrlPattern: "https://mcp.example/*"}});
    impl.storage.gatekeepers.put({id: 3, class: {}, creationSpec: {type: "gatekeeper", vendorId: "github",
      typeUrlPattern: "https://github.com/*"}});
    await fn(impl);
  });
}

describe("the approval queue's user assertion", () => {
  const ask = (impl: any, id: number) => impl.openGatekeeperSession(id, {
    startSession: (queue: any) => queue.getUserAssertion(),
  }, {from: "agent", chatId: 1});

  it("names the workspace owner to a listed vendor", () => withWorkspace(async impl => {
    let token = await ask(impl, 2);
    expect(decode(token.split(".")[1])).toMatchObject({ sub: OWNER, aud: "mcp" });
    expect(await verify(token, configured)).toBe(true);
  }));

  it("is null for an unlisted vendor or a vendorless connection", () => withWorkspace(async impl => {
    expect(await ask(impl, 3)).toBeNull();
    impl.storage.gatekeepers.put({id: 4, class: {}, creationSpec: {type: "aiModel", modelId: "m",
      provider: "anthropic", modelName: "m"}});
    expect(await ask(impl, 4)).toBeNull();
  }));

  it("is handed to applyAction for a listed vendor, and omitted otherwise", () => withWorkspace(async impl => {
    let received: unknown[] = [];
    impl.getGatekeeperFacet = async () => ({
      applyAction: async (...args: unknown[]) => { received = args; },
    });
    let author = {type: "user", id: "owner", name: "Owner"};
    let apply = async (gatekeeperId: number) => {
      received = [];
      await impl.submitAction(gatekeeperId, 1, {
        title: "Call", description: "", implementsRevert: false, autoApprovable: false,
      }, {from: "user"});
      let record = [...impl.storage.actions.list()].find((r: any) =>
          r.type === "action" && r.gatekeeperId === gatekeeperId);
      await impl.applyPendingAction(record, author, false);
      expect(received).toHaveLength(3);
      return received[2];
    };
    expect(decode((await apply(2) as string).split(".")[1])).toMatchObject({ sub: OWNER, aud: "mcp" });
    expect(await apply(3)).toBeUndefined();
  }));
});
