import { afterEach, expect, it, vi } from "vitest";
import { createProductKey, productAuthorization } from "../src/product-auth.js";

afterEach(() => vi.unstubAllGlobals());

it("pins the exchange, answers the district nonce, and signs a fresh audience-bound product proof", async () => {
  const issuer = "https://district.example",
    endpoint = "https://play.example/mcp";
  const subject = "header." + btoa(JSON.stringify({ client_id: "district-client" })) + ".signature";
  const key = await createProductKey();
  const proofs: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe(issuer + "/oauth/token");
      const form = new URLSearchParams(String(init.body));
      expect(form.get("subject_token")).toBe(subject);
      expect(form.get("resource")).toBe(endpoint);
      expect(form.get("client_id")).toBe("district-client");
      const proof = new Headers(init.headers).get("DPoP")!;
      proofs.push(proof);
      if (proofs.length === 1)
        return Response.json(
          { error: "use_dpop_nonce" },
          { status: 400, headers: { "DPoP-Nonce": "challenge" } },
        );
      expect(
        JSON.parse(atob(proof.split(".")[1]!.replaceAll("-", "+").replaceAll("_", "/"))).nonce,
      ).toBe("challenge");
      return Response.json({ token_type: "DPoP", access_token: "product-access" });
    }),
  );
  const auth = await productAuthorization(
    issuer,
    endpoint,
    "mcp:tools play:read",
    subject,
    key,
    "POST",
    {},
  );
  expect(auth.token).toBe("product-access");
  const [header, payload, signature] = auth.proof.split(".") as [string, string, string];
  const from64 = (v: string) =>
    Uint8Array.from(atob(v.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
  const claims = JSON.parse(new TextDecoder().decode(from64(payload)));
  expect(claims.htu).toBe(endpoint);
  expect(claims.htm).toBe("POST");
  expect(from64(claims.ath)).toEqual(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(auth.token))),
  );
  const publicKey = await crypto.subtle.importKey(
    "jwk",
    key.publicJwk,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["verify"],
  );
  expect(
    await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      publicKey,
      from64(signature),
      new TextEncoder().encode(header + "." + payload),
    ),
  ).toBe(true);
  expect(new Set([...proofs, auth.proof]).size).toBe(3);
});
