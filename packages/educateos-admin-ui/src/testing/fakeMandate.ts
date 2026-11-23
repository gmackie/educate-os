// Builds Attest agent mandate JWSs for the console's tests. Not a test file.

const b64url = (value: unknown) => btoa(JSON.stringify(value)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");

/** A compact JWS around `payload`, with a placeholder signature: the console never checks it. */
export const fakeMandateJws = (payload: Record<string, unknown> = {}) =>
  `${b64url({ alg: "ES256", kid: "k1" })}.${b64url({
    schema: "attest.agent-mandate/v1",
    id: "mdt_1",
    issuer: "https://attest.example",
    subject: "prn_fk-teacher-1",
    tenant: "dst_fake",
    delegate: { clientId: "https://agent.example/client", keyThumbprint: "abc" },
    audience: "https://educateos.fake.example/mcp",
    actions: ["read", "draft"],
    constraints: { resources: ["gradebook"], purposes: ["grading"], terms: {} },
    issuedAt: 1_790_000_000_000,
    validFrom: 1_790_000_000_000,
    validUntil: 4_102_444_800_000,
    statusRef: "https://attest.example/status/1",
    mayDelegate: false,
    maxDelegationDepth: 0,
    ...payload,
  })}.c2lnbmF0dXJl`;
