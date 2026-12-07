// Access tokens and DPoP proofs under the delegated identity profile
// (`docs/educateos/product-contracts/identity.md`), for the conformance checks to present.
import { calculateJwkThumbprint, exportJWK, generateKeyPair, SignJWT, type JWK } from "jose";
import { DISTRICT_GRANT_TYPE, type DistrictGrantSigner } from "./district-grant.ts";

/** The claims of an access token under the delegated identity profile (RFC 9068 plus `district`). */
export interface AccessTokenClaims {
  /** The EducateOS issuer: the district's origin. */
  iss: string;
  /** The person's EducateOS principal ID; with `iss`, the issuer-qualified principal. */
  sub: string;
  /** The product's MCP resource URL: exactly one audience. */
  aud: string;
  /** Space-separated scopes. */
  scope: string;
  /** The EducateOS district ID the person belongs to. */
  district: string;
  /** The OAuth client the person delegated to (RFC 9068 §2.2). */
  client_id: string;
  /** RFC 8693 §4.1: the client acting for the person. Absent on a service-account token. */
  act?: { sub: string };
  /** Issued at, in Unix seconds. */
  iat: number;
  /** Expiry, in Unix seconds: at most 300 after `iat`. */
  exp: number;
  /** A unique token ID. */
  jti: string;
  /** RFC 9449 §6: the thumbprint of the key the token is bound to. */
  cnf?: { jkt: string };
}

/**
 * What signs the tokens the checks present: an issuer the product under test trusts. A product
 * configures its staging or test deployment to trust `issuer` with `jwks`.
 */
export interface ConformanceTokenSigner {
  /** The issuer URL, as `iss`. */
  readonly issuer: string;
  /** Signs `claims` as a `typ: at+jwt` JWS. */
  sign(claims: AccessTokenClaims): Promise<string>;
}

/** A {@link ConformanceTokenSigner} with its own fresh key, for tests. It signs district grants too. */
export interface TestIssuer extends ConformanceTokenSigner, DistrictGrantSigner {
  /** The public JWKS the product under test must trust for `issuer`. */
  jwks(): { keys: JWK[] };
}

/** A test issuer at `issuer` with a fresh ES256 key. Never use it outside tests. */
export async function createTestIssuer(issuer: string): Promise<TestIssuer> {
  const { privateKey, publicKey } = await generateKeyPair("ES256", { extractable: true });
  const jwk = { ...(await exportJWK(publicKey)), alg: "ES256", use: "sig" };
  const kid = await calculateJwkThumbprint(jwk);
  return {
    issuer,
    jwks: () => ({ keys: [{ ...jwk, kid }] }),
    sign: (claims) => new SignJWT({ ...claims }).setProtectedHeader({ alg: "ES256", typ: "at+jwt", kid }).sign(privateKey),
    signDistrictGrant: (claims, header) =>
      new SignJWT({ ...claims }).setProtectedHeader({ alg: "ES256", typ: header?.typ ?? DISTRICT_GRANT_TYPE, kid }).sign(privateKey),
  };
}

/** A client's DPoP key (RFC 9449): it signs a proof for each request. */
export interface DpopKey {
  /** The public key's RFC 7638 thumbprint, for `cnf.jkt`. */
  readonly jkt: string;
  /** A proof for one request, over `accessToken` (`ath`) and the server's `nonce` when it sent one. */
  proof(request: { method: string; url: string; accessToken: string; nonce?: string }): Promise<string>;
}

async function sha256Base64Url(value: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** A fresh ES256 DPoP key. */
export async function createDpopKey(): Promise<DpopKey> {
  const { privateKey, publicKey } = await generateKeyPair("ES256", { extractable: true });
  const jwk = await exportJWK(publicKey);
  const jkt = await calculateJwkThumbprint(jwk);
  return {
    jkt,
    async proof({ method, url, accessToken, nonce }) {
      const htu = new URL(url);
      htu.search = "";
      htu.hash = "";
      return new SignJWT({
        htm: method,
        htu: htu.href,
        jti: crypto.randomUUID(),
        ath: await sha256Base64Url(accessToken),
        ...(nonce === undefined ? {} : { nonce }),
      })
        .setProtectedHeader({ alg: "ES256", typ: "dpop+jwt", jwk })
        .setIssuedAt()
        .sign(privateKey);
    },
  };
}

/**
 * How a request carries its token: a bearer string, or a DPoP-bound token and its key. `none`
 * sends no `Authorization` header.
 */
export type Credential =
  | { readonly kind: "none" }
  | { readonly kind: "bearer"; readonly token: string }
  | { readonly kind: "dpop"; readonly token: string; readonly key: DpopKey };
