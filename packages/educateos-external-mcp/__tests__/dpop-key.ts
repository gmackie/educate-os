// A client's DPoP key for tests of a resource that checks RFC 9449 proofs.
import { calculateJwkThumbprint, exportJWK, generateKeyPair, SignJWT } from "jose";

/** A test DPoP key: its thumbprint, for `cnf.jkt`, and proofs over an access token. */
export interface DpopTestKey {
  readonly jkt: string;
  /** A proof over `accessToken` for `POST <htu>`; `claims` override the defaults, and `undefined` drops one. */
  proof(accessToken: string, claims?: Record<string, unknown>): Promise<string>;
}

async function sha256Base64Url(value: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** A fresh ES256 DPoP key whose proofs default to `POST https://school.northfield.example/mcp`, issued now. */
export async function dpopKey(htu = "https://school.northfield.example/mcp"): Promise<DpopTestKey> {
  const { privateKey, publicKey } = await generateKeyPair("ES256");
  const jwk = await exportJWK(publicKey);
  return {
    jkt: await calculateJwkThumbprint(jwk),
    async proof(accessToken, overrides = {}) {
      const claims: Record<string, unknown> = {
        htm: "POST",
        htu,
        iat: Math.floor(Date.now() / 1000),
        jti: crypto.randomUUID(),
        ath: await sha256Base64Url(accessToken),
        ...overrides,
      };
      for (const [k, v] of Object.entries(claims)) if (v === undefined) delete claims[k];
      return new SignJWT(claims).setProtectedHeader({ alg: "ES256", typ: "dpop+jwt", jwk }).sign(privateKey);
    },
  };
}
