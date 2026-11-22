# ADR-0017: Nathan, Gatekeeper, and Attest integration

- Status: Accepted
- Date: 2026-11-22
- Related ADRs: [ADR-0001](0001-district-data-ownership.md), [ADR-0003](0003-principal-identity.md),
  [ADR-0009](0009-clr-issuer.md), [ADR-0010](0010-one-rule-table-and-record-grants.md),
  [ADR-0014](0014-one-origin-per-district.md)

## Context

EducateOS districts deploy an LMS-lite, an organization `/mcp` endpoint (supporting MCP
`2026-07-28` multi-round-trip approval prompts and `2025-11-25`), and an optional AI Workshop in
their own Cloudflare account. Three companion open-source projects solve adjacent trust layers in
the same Cloudflare Workers ecosystem:

1. **Nathan** (`gmackie/nathan`): a self-hosted Better Auth + Cloudflare Workers IdP with social
   OAuth, inbound SAML/SCIM, org RBAC (`NATH-13`), remote MCP OAuth (`NATH-14`), and RFC 9068
   access tokens (`NATH-15`).
2. **Gatekeeper** (`gmackie/gatekeeper`): an OPA/Rego/Wasm authorization control plane and portable
   PDP (`@gatekeeper/pdp`) with Nathan Org PIP (`GATE-9`), Attest verification-result challenges
   (`GATE-10`/`GATE-11`), and a write-ahead hash-chained decision ledger with RFC 6962 Merkle
   epochs (`GATE-12`).
3. **Attest** (`gmackie/attest`): pure Web Crypto ES256 signed operational agent mandates and exact
   transaction approvals (`@attest/mandates`: `attest.agent-mandate/v1`,
   `attest.agent-approval/v1`, conjunctive OAuth intersection), short-lived verifier assertions
   (`attest.verification-result/v1`), and privacy-preserving education credentials.

Integrating them naively — for example by routing district requests through a shared SaaS PDP or
replacing EducateOS's academic ABAC rules with remote calls — would violate ADR-0001 (district data
ownership, no central control plane in the classroom path) and break zero-dependency adoption via
`npx launch-educate-os`.

## Decision

Compose Nathan, Gatekeeper, and Attest as **opt-in, district-account-local layers** that intersect
with — and never weaken — EducateOS's existing guarantees.

### 1. Keep `mode: "builtin"` MCP as the zero-dependency default; add first-class `mode: "nathan"`

- `DISTRICT_CONFIG.mcp` supports three modes:
  - `mode: "builtin"` (default): self-contained Cloudflare Access-backed OAuth 2.1 inside
    `DistrictObject` plus `edum_*` scoped personal tokens.
  - `mode: "nathan"` (`NathanMcpAuthority` in `@educateos/external-mcp/nathan-auth`): advertises
    Nathan's MCP authorization server (`https://<nathan>/mcp-oauth`) in RFC 9728 metadata while
    verifying `EdDSA` RFC 9068 `at+jwt` tokens under Nathan's unified issuer
    (`https://<nathan>/api/auth`, `jwksUri: https://<nathan>/api/auth/jwks`,
    `principal_kind: "agent"`, `nathan_grant`, lifetime `<= 300 s`).
  - `mode: "external"`: generic OAuth protected resource (`DelegatedResourceAuthority`), extended
    with an optional `authorizationServer` URL when RFC 8414 metadata differs from JWT `iss`.
- **Live revocation (60-second guarantee):** `NathanMcpAuthority` checks active grants via the
  same-account `NATHAN` (`NathanVerifier.mcpGrant`) service binding when bound, or
  `POST <nathanOrigin>/mcp-oauth/grant` with a per-token cache clamped to at most 30 seconds.
  Unreachable Nathan or JWKS fails closed with HTTP `503 temporarily_unavailable` (`Retry-After: 5`)
  so clients retry instead of discarding valid tokens.
- **Delegation bridging:** Token `roles` claims are never read for authorization. `(iss, sub)` is
  resolved through EducateOS's live directory (ADR-0003). If the teacher created an explicit
  per-class IF-06 delegation for `(issuer, client_id)`, Nathan's live scopes are intersected with
  it. Otherwise, unless `requireExplicitDelegation: true`, verified scopes (`lms:read`,
  `lms:draft`, `lms:write`, `mcp:tools`) are bridged into a staff-only IF-06 delegation bounded by
  the person's live roster scope; `official-grade`, `personal-private`, and `restricted` remain
  non-delegable, and consequential writes still wait in the approval queue.
- **Browser/API sign-in:** `DISTRICT_CONFIG.nathanAuth` enables `nathanRequestVerifier` alongside
  Cloudflare Access (`composeRequestVerifiers`), resolving Nathan `user` and `machine` `at+jwt`
  tokens (and optional `NATHAN` gateway binding) through ADR-0003 `(iss, sub)` links.

### 2. Gatekeeper as a strictly-narrowing PDP overlay + GATE-12 hash-chained decision ledger

- EducateOS's in-process `PolicyEngine` remains the non-bypassable FERPA, roster, classification,
  and delegation floor.
- `ExternalPolicyOverlay` (`packages/educateos-policy/src/gatekeeper-pdp.ts`) runs **only after**
  the local floor allows a tool call. `createGatekeeperHttpOverlay` talks to a district-owned
  Gatekeeper Worker (via same-account `GATEKEEPER` service binding or HTTPS origin, supporting both
  `/api/tenants/:tenant/authorize` and OpenID AuthZEN `/api/access/v1/evaluation`).
- Verdicts can only narrow: `allow`, `deny`, `require-approval`, `challenge` (`mfa_required` or
  `attest_presentation_required` with signed `attest.proof-request/v1` challenges), or
  `indeterminate` (fails closed).
- `decision-ledger.ts` and `DurableObjectDecisionLedger` implement Gatekeeper's exact `GATE-12`
  hash-chain format (`gatekeeper.decision/v1` salted commitments, `gatekeeper.leaf/v1` chain,
  RFC 6962 / RFC 9162 Merkle epoch sealing, and third-party `verifyDecisionProof`), with zero PII
  in commitments or roots and an optional `DecisionRootAnchor` port (`ATTE-19`).

### 3. Attest `@attest/mandates` for exact approvals + `DistrictClrIssuer` (ADR-0009)

- Every queued tool call computes a canonical Attest-compatible SHA-256 `operationCommitment` over
  `{schema: "educateos.tool-operation/v1", tool, action, channel, subject, target, input}`.
- `attest-mandates.ts` provides pure Web Crypto ES256 P-256 codecs wire-compatible with
  `@attest/mandates` (`attest.agent-mandate/v1`, `attest.agent-approval/v1`,
  `assertOAuthMandateIntersection`) and Gatekeeper's Attest PEP (`attest.verification-result/v1`).
- `SchoolToolRunner.approve(...)` accepts an optional signed `attest.agent-approval/v1` JWS bound
  to `operationCommitment`, and `createSchoolMcpApi` forwards `_meta["attest.presentations"]` on
  tool retries for Gatekeeper `attest_presentation` challenges.
- `DistrictClrIssuer` (`packages/educateos-portability/src/clr-issuer.ts`) implements ADR-0009's
  `ClrIssuer` seam using district-owned Ed25519 keys (K1), teacher-approved A1/A2 assertions only,
  salted hashed SIS/OneRoster IDs (L3), W3C Bitstring Status Lists (131,072+ entries), `partial: true`,
  and an `exportAttestEducationAssertions` method for privacy-preserving presentations. Unaudited
  ZK circuits and mainnet blockchain writes remain strictly out of the classroom critical path.

## Consequences

- Zero-dependency Cloudflare districts continue working unchanged with `npx launch-educate-os`.
- Districts adopting Nathan run `npx launch-educate-os mcp enable --mode nathan --nathan-origin https://login.<domain>`
  to switch `/mcp` to Nathan (`NATH-14`/`NATH-15`) and automatically trust `<nathanOrigin>/api/auth`.
- Districts adopting Gatekeeper gain custom Rego tool policies, Attest assurance challenges, and
  tamper-evident Merkle decision receipts inside their own Cloudflare account.
- No changes are required in `packages/workshop-backend` or `packages/workshop-shared`.
