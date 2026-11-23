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
  tokens through ADR-0003 `(iss, sub)` links. (Nathan's `NathanVerifier` entrypoint has no
  request-verification method, so the district verifies the token itself; DPoP-bound tokens are
  refused, since no proof of possession is checked.)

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
- **Outbound Workshop MCP governance.** The Workshop's MCP connectors (`gatekeeper-mcp`,
  `gatekeeper-mcp-portal`) can ask the same Gatekeeper about each outbound tool call
  (`packages/mcp-shared/src/pdp.ts`). Administrator-configured only (`MCP_PDP_*` Worker vars, optional
  `MCP_PDP` service binding); absent configuration keeps `readOnlyHint` classification exactly as it
  was. Asked in `callTool` and again in `applyAction` before an approved call is sent. `deny` and
  every indeterminate, unanswerable-challenge, timeout, non-200, or redirect outcome refuse;
  `challenge`/`approval_required` queues the call (even a read) with `autoApprovable: false`; nothing
  widens. Action `workshop.mcp.<tool>` (the reviewed canonical key for Gatekeeper's `mcp-tool`
  catalog binding `tool:<name>`), resource `mcp:<host><path>`, purpose `mcp.tool.read|write`; tool
  arguments are never sent. The Worker's PEP credential authenticates every request. For per-user
  decisions the kernel issues **user assertions**: `ApprovalQueue.getUserAssertion()` (and a third
  `applyAction` argument at apply time) returns a 60-second ES256 JWS, `typ` `workshop-user+jwt`,
  with `sub` the workspace owner's opaque Workshop user ID (no name or email), `aud` the
  connector's vendor id, and a `jti`, signed with the deployment's `USER_ASSERTION_SIGNING_KEY` and
  published as a JWKS at `/api/user-assertion/jwks`. It is issued only to vendors the deployment
  lists in `USER_ASSERTION_AUDIENCES` (env vars, so neither a gatekeeper nor an admin session can
  turn it on), names a user without granting anything, and is accepted nowhere in the Workshop.
  The connectors send it in a `workshop-user-assertion` header (and as the AuthZEN subject), never
  log it, and refuse a call if the Workshop fails to give one. Gatekeeper must verify it in its
  trusted-PEP `authenticate` port to decide per user; that wiring is Gatekeeper's, not this repo's.
  The protocol client is reimplemented narrowly in `mcp-shared` rather than importing
  `@educateos/policy`, keeping the generic Workshop library free of EducateOS contracts.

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
- `AttestMandateGate` verifies `_meta["attest.mandates"]` chains on district `/mcp` tool calls and
  intersects them with the verified OAuth grant (`assertOAuthMandateIntersection`).
  - **Holder key via DPoP.** The district's built-in authorization server supports RFC 9449: a
    token request with a DPoP proof gets an access token bound to the proof's key (`cnf.jkt`,
    `token_type: DPoP`), its refresh token is bound to the same key, and `/mcp` accepts such a token
    only as `Authorization: DPoP` with a fresh proof over this request and token (`htm`, `htu`,
    `ath`, `iat` within 60 s back and 30 s ahead, `jti` single use per key in the district Durable
    Object). The proven `jkt` travels in `VerifiedClientGrant.keyThumbprint`, and the gate requires
    the leaf mandate's `delegate.keyThumbprint` to equal it, which is the holder binding
    `@attest/mandates/oauth` expects ("sender key from fully verified RFC 9449 DPoP proof"). DPoP
    is optional per client unless `mcp.requireDpop` is set; a bearer token keeps the documented
    `client_id`-only binding. Nathan rejects `cnf`, and external issuers' tokens are checked as
    bearer tokens, so those modes stay `client_id`-bound; both refuse a `DPoP` presentation and a
    token carrying `cnf`. Server-provided nonces (§8, §9) are required unless
    `mcp.dpopNonces` is false, and `dpop_jkt` (§10) binds the authorization code to a key.
  - **Live revocation.** Mandate status is digest-bound, as in `@attest/mandates` `LocalStatusRegistry`,
    but the district is its own authority: an `agent-mandate` resource kind and a district-stored
    revocation list (`educateos_agent_mandate_revocations`, one row per digest: who, when, and
    `subject` or `admin`; never the mandate), read by the gate on every mandated call (one
    primary-key lookup; a failed read refuses as `status_unavailable`). `revokedDigests` in
    configuration remains a seed. Authorization is two policy rules: `agent-mandate.subject.revoke`
    lets a staff member, over `http`, revoke a mandate they own, and ownership is only known when
    the mandate's payload is shown (`POST /api/teacher/mcp/mandates/revoke` with the JWS), so a
    digest alone can never prove whose a mandate is; the signature need not verify, since the
    digest commits to the payload and a forged payload revokes only itself.
    `admin.agent-mandates.manage` lets a district admin revoke any digest and list revocations
    (`/api/admin/mcp/mandates/*`). Each decision is the content-free audit record, with the digest
    as resource ID. Revocation is final. `agent-mandate` is not a delegable kind.
- The district Worker wires it in as an opt-in (`DISTRICT_CONFIG.clr` plus the `CLR_SIGNING_KEY`
  and `CLR_RETIRED_KEYS` secrets, `packages/educateos-district-worker/src/clr.ts`): a student takes
  their CLR with `student.exportClr`, authorized exactly as their archive export is; a district
  administrator revokes one with `admin.revokeClr`, audited; and the district publishes
  `/.well-known/did.json`, `/credentials/issuer`, `/credentials/jwks.json` and the signed status
  list `/credentials/status/1` on its own origin. Credentials are EdDSA VC-JWTs by default, or
  carry ADR-0009's recommended `eddsa-rdfc-2022` embedded proofs on request; they assert A1 course
  completions and teacher-approved A2 competency attainments; and a minor's guardian requests and
  holds theirs (`guardian.childClr`). ADR-0009's "Implementation" section lists what still departs
  from its recommendation.

## Consequences

- Zero-dependency Cloudflare districts continue working unchanged with `npx launch-educate-os`.
- Districts adopting Nathan run `npx launch-educate-os mcp enable --mode nathan --nathan-origin https://login.<domain>`
  to switch `/mcp` to Nathan (`NATH-14`/`NATH-15`) and automatically trust `<nathanOrigin>/api/auth`.
- Districts adopting Gatekeeper gain custom Rego tool policies, Attest assurance challenges, and
  tamper-evident Merkle decision receipts inside their own Cloudflare account.
- The GATE-12 decision ledger is an opt-in district feature, `DISTRICT_CONFIG.decisionLedger`
  (`{ "enabled": true, "sealIntervalMinutes"?: 60, "maxLeavesPerEpoch"?: 10000, "anchor"?: { "url": "https://…" } }`):
  - **Write-ahead, same commit.** `HashChainedAuditTrail` wraps the district's
    `DurableObjectPolicyAuditSink` over a `DurableObjectDecisionLedger` on the same SQLite storage;
    the leaf and its audit row are written in one `transactionSync`, so neither exists without the
    other, and a failed append fails the decision closed. It still is the district's
    `PolicyAuditReader` and `PolicyAuditRetention`.
  - **Collision-free IDs.** Ledger IDs are `dec_<correlationId>_<uuid>`, never a per-instance
    counter: a counter restarted with the Durable Object and collided with `decision_id UNIQUE`,
    which would have failed every decision after a restart closed.
  - **Sealing** runs on the district's existing hourly Cron Trigger (`runScheduled`), when at least
    `sealIntervalMinutes` (60..10080) have passed since the latest epoch, up to 10 epochs of
    `maxLeavesPerEpoch` per run. A failure is logged (`district.cron.decision-ledger.seal.failed`)
    and never thrown, so no request or other job is affected.
  - **Retention-compatible redaction.** Ledger rows are append-only at the storage layer: deletes and
    epoch changes are refused by triggers, and the only updates allowed are sealing (setting an
    epoch that covers the row, once) and redaction (nulling `salt` and `canonical` together on a
    sealed row). When the home-learning retention purge (ADR-0016) deletes family decisions from the
    audit trail, the same sealed leaves are redacted; `leaf_hash`/`prev_hash` stay, so the chain and
    every sealed Merkle root (and every proof exported earlier) still verify, while
    `proofForDecision` returns nothing for a redacted leaf. Leaves not yet sealed are redacted by the
    first purge after their seal. Gatekeeper's reference ledger has no redaction; this is an
    EducateOS extension that keeps its wire format.
  - **Proofs.** District administrators (the `admin.district.audit-log` rule, as for the SCHO-376
    decision log) read `GET /api/admin/audit/ledger[?correlationId=…]` (the latest sealed epoch, and
    one request's ledger IDs) and `GET /api/admin/audit/ledger/proofs/:decisionId` (a
    `gatekeeper.decision-proof/v1` bundle plus the latest epoch), which anyone verifies with
    `verifyDecisionProof`.
  - **Anchoring (ATTE-19) is optional.** With `anchor.url`, each sealed root is POSTed as
    `educateos.decision-root/v1` (`{epoch, root, size, firstSeq, lastSeq, sealedAt}`) through the
    `DECISION_ANCHOR` service binding or HTTPS, with `DECISION_ANCHOR_TOKEN` as a bearer secret when
    set; a failure leaves the epoch sealed with `anchor: null`. An on-chain Attest anchor remains a
    `DecisionRootAnchor` port to fill.
  - The separate external MCP Worker (`@educateos/external-mcp`) keeps its own storage and does not
    keep a ledger.
- The only kernel change is the opt-in user assertion above (`workshop-shared` `gatekeeper.ts`,
  `workshop-backend` `user-assertion.ts`); with its two env vars unset the kernel behaves as before.
