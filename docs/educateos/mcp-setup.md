# Setting up MCP

- Audience: district/school owners and IT, using `npx launch-educate-os`.
- Status: built and tested across `@educateos/external-mcp`, `@educateos/district-worker`, `@educateos/admin-ui`, `@educateos/teacher-ui`, `@educateos/installer`, and `launch-educate-os` (including full LMS-lite tools, built-in Cloudflare OAuth 2.1, scoped personal bearer tokens, and Management UI approval queues). Validated in production on Northfield and Harbor on 2026-11-21, and again over MCP 2026-07-28 (approval prompts included) on 2026-11-22, with a scripted OAuth client and the official MCP client SDK ([evidence](mcp-validation/README.md)). No Claude or ChatGPT app has connected to a district yet.
- Commands: `npx launch-educate-os mcp status | enable | disable | clients | add` ([launch-installer.md](launch-installer.md#mcp-setup-scho-407)
  has how they work).

MCP (the Model Context Protocol) is how AI tools reach outside services. EducateOS uses it two ways,
and they are set up separately:

| | Your district's MCP endpoint | The Workshop's MCP connectors |
| --- | --- | --- |
| Direction | Outside AI clients call **your district's LMS-lite** | **Workshop agents** call outside MCP servers |
| Who uses it | Staff, from Claude, ChatGPT, Claude Code, VS Code, Cursor, or CLI tools | District administrators connect servers; agents and Gadgets are granted them |
| Where it lives | The district Worker's `/mcp` (55+ LMS-lite tools), turned on by `DISTRICT_CONFIG.mcp` | `gatekeeper-mcp` (MCP Server) and `gatekeeper-mcp-portal` (MCP Server Portal) |
| Sign-in | **Built-in Cloudflare OAuth 2.1** backed by your school's Cloudflare Access login (zero external IdP) + optional scoped personal bearer tokens in the Management UI; or an external OAuth issuer | Each server's own sign-in (OAuth), or none |
| Management UI | Built-in at `https://<your hostname>/admin/#/mcp` (district admins) and `/teach/#/mcp` (teachers) | Workshop `/ai/admin?tab=gatekeepers` |

**The AI workspace already has your district's tools.** You do not add your district's own `/mcp`
endpoint to the Workshop. Where the Workshop signs people in through the district (a principal
resolver), every person gets the **School** connector by default: the same tool catalog as `/mcp`,
built once by the district for both, decided by the same policy engine and tool runner, over a
direct service binding instead of HTTP, acting as that person and with every change waiting for
their approval in the Workshop. An administrator
chooses whether it is everyone's (`/ai/admin?tab=gatekeepers`, EducateOS: Enabled) or offered
(Optional, the default), and the district's `workshopPolicy.personalConnectors` must list
`educateos`. See the [EducateOS connector's README](../../packages/gatekeeper-educateos/README.md).

Start with `npx launch-educate-os mcp status` in the directory holding `educateos-install.json`. It
reports both sides and checks the endpoint live. Set `CLOUDFLARE_API_TOKEN` to also check the
connectors' Workers in your account.

## Minimal setup: School LMS Lite + MCP Server on Cloudflare

These steps require both a launcher with the school configuration wizard and a signed school
release with built-in OAuth. On 2026-11-25 the public npm package was 0.3.0 and the release mirror
served `r000005-836bb3f`. That pair predates built-in OAuth. An operator testing a newer signed
release can supply its directory to the matching launcher with `--release-dir <directory>`.
See the [district install runbook](runbooks/district-install.md) for the published pair.

A school or district owner can deploy the entire LMS-lite + full MCP server + Management UI into their
own Cloudflare account with one command and **no external identity server**:

```sh
npx launch-educate-os
```

1. In the wizard, install the district LMS and let the wizard write your starting configuration from a
   few questions. Built-in Cloudflare OAuth 2.1 MCP (`mode: "builtin"`, `allowDrafts: true`) is enabled
   automatically.
2. When asked whether to turn on the AI Workshop / AI Gateway:
   - Choose **No** for **LMS-lite + MCP-only mode** (just the district LMS, full `/mcp` server, and
     Management UI — no AI Gateway or AI Workshop needed).
   - Choose **Yes** to also run the AI Workshop at `/ai`.
3. Once installed, open `https://<your hostname>/admin/#/mcp` (or `/teach/#/mcp` for teachers) to copy
   ready-to-paste client configs, mint scoped personal tokens for CLI tools, revoke delegations, and
   approve or decline queued MCP writes.

For an existing install that does not yet have `DISTRICT_CONFIG.mcp`:

```sh
npx launch-educate-os mcp enable
npx launch-educate-os --config educateos-install.json
```

Pass `--strict-writes` to `mcp enable` if you want draft tools (new draft modules, activities and
quizzes, teacher-only feedback and scores) to also wait in the approval queue instead of running immediately.

## 1. Add an MCP server to the AI Workshop

```sh
npx launch-educate-os mcp add --server-url https://mcp.example.org/mcp
```

1. **It checks the server** the way the Workshop's MCP Server connector will connect: an MCP
   `initialize` with no credentials. A server that answers needs no sign-in. A server that answers
   401 is followed to its OAuth metadata (RFC 9728) and its authorization server's (RFC 8414). The
   connector registers itself (dynamic client registration, RFC 7591) and signs in with PKCE, so a
   server without registration fails here: reach it through a portal configured with a token
   instead. An `http://`, private, loopback or cloud-metadata address is refused, as the Workshop
   refuses it. The check runs from your machine; the Workshop connects from Cloudflare, so a server
   only your network can reach will still fail there.
2. **It changes the answers file**, after showing the changes and asking (`--yes` without a terminal):
   - `gatekeepers` gains `gatekeeper-mcp`, which installs the MCP Server connector's Worker.
   - On an install with the district LMS, `DISTRICT_CONFIG.workshopPolicy.connectors` gains
     `{"vendorId": "mcp", "access": "all"}`. The district decides every Workshop capability, and this
     grant lets **district administrators** connect MCP servers. Teachers can't: `teacherConnectors`
     is for connectors confined to a teacher's own teaching, and an arbitrary server isn't. If
     `DISTRICT_CONFIG` has no `workshopPolicy` at all, the district refuses every Workshop capability;
     the launcher reports that and leaves it to you to write one.
3. **Apply the answers**: `npx launch-educate-os plan --config educateos-install.json` to review, then
   `npx launch-educate-os --config educateos-install.json`. Like `upgrade`, this installs the newest
   release; pass `--release <id>` to stay on yours.
4. **In the Workshop** (`https://<your hostname>/ai/`):
   1. `admin?tab=gatekeepers`: check **MCP Server** is on. Connectors are on unless an administrator
      turned them off, and this is where you turn one off for everyone.
   2. As a district administrator, open `gatekeepers` (Connectors), choose **MCP Server**, **Connect**,
      paste the server's address and sign in at the server if it asks. The address is fixed at
      connect; reconnecting can't point the account at another server.
   3. Grant it to an agent or Gadget: **All tools**, or **Choose tools** to allow only the ones you
      tick. Tools added later are refused under **Choose tools**.
5. **Check**: `npx launch-educate-os mcp status`.

Approvals are fixed by the connector, not configured: tools the server marks read-only run at once
and are recorded; every other call, including tools with no marking, waits for a person to approve
it. Nothing a pasted server claims can make a write skip approval. A Gadget bound to an MCP server
can be opened only by its owner.

### The MCP Server Portal

The portal connector reaches every server behind one portal, typically a Cloudflare MCP server
portal, where Access decides who may connect and Gateway logs the traffic. Its portal is the
connector's deploy inputs (`MCP_PORTAL_URL`, `MCP_PORTAL_NAME`, `MCP_PORTAL_AUTH`,
`MCP_PORTAL_TRUST_ANNOTATIONS`, `MCP_PORTAL_HIDDEN_SERVER_IDS`, and the `MCP_PORTAL_TOKEN` secret; see
`packages/gatekeeper-mcp-portal/README.md`). Only the URL is required; the rest may be left out.
This needs `launch-educate-os` 0.3.0 or later and a release built after SCHO-409 (r000004 or later).

```sh
npx launch-educate-os mcp add --connector portal \
  --portal-url https://portal.northfield.example/mcp --portal-name "District tools" --portal-auth oauth
```

It adds `gatekeeper-mcp-portal` to `gatekeepers`, the URL, name and sign-in to
`gatekeeperInputs["gatekeeper-mcp-portal"]`, and a `{"vendorId": "mcpportal", "access": "all"}`
grant to `DISTRICT_CONFIG.workshopPolicy.connectors`. On a terminal it asks for anything not given.
The answers file never holds a secret, so for `--portal-auth token` the apply reads the token from
`EDUCATEOS_SECRET_GATEKEEPER_MCP_PORTAL__MCP_PORTAL_TOKEN`; once set, later applies keep it without
being given it again, and `mcp status` fails a token portal whose Worker has none. The trust and
hidden-server settings are set by hand in `gatekeeperInputs`. Each grant names one upstream server:
the connector offers no grant over the whole portal.

### Checking outbound calls with Gatekeeper (optional)

A district running a Gatekeeper Worker (ADR-0017) can have it check every tool call either MCP
connector makes, before the call runs and again before an approved call is sent. It can only
narrow: refuse a call, or make a person approve one (even a read-only one) that would otherwise
run at once or be auto-approved. If Gatekeeper is down, times out, or gives any unclear answer, the
call is refused. Nothing changes until you set it up.

Set these on the `gatekeeper-mcp` and/or `gatekeeper-mcp-portal` Worker (deployment configuration,
not `cloudflare.config.ts`; they are not wizard inputs yet):

| Setting | Value |
| --- | --- |
| `MCP_PDP_ORIGIN` | Gatekeeper origin, e.g. `https://gatekeeper.northfield.example` |
| `MCP_PDP_TENANT` | Gatekeeper tenant for the district |
| `MCP_PDP_TOKEN` (secret) | Credential of the Workshop's PEP principal at Gatekeeper |
| `MCP_PDP_PROTOCOL` | `tenant-authorize` (default) or `authzen` (then also `MCP_PDP_AUTHZEN_SUBJECT`) |
| `MCP_PDP` (optional) | Service binding to the Gatekeeper Worker in the same account |

Write policies for actions `workshop.mcp.<tool name>` on resource `mcp:<host><path>`, with purpose
`mcp.tool.read` or `mcp.tool.write`; return `challenge` / `approval_required` to require a person's
approval. Tool arguments are never sent. By default calls are evaluated as the Workshop's PEP
principal, not the individual user.

To have Gatekeeper decide per user, also set these on the **Workshop backend** Worker:

| Setting | Value |
| --- | --- |
| `USER_ASSERTION_SIGNING_KEY` (secret) | A P-256 private key, base64 PKCS#8 (`openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -outform DER \| base64`) |
| `USER_ASSERTION_AUDIENCES` | The connectors to issue assertions to, by vendor id: `mcp`, `mcp_portal`, or both, comma-separated |

Each tool call then also carries, in a `workshop-user-assertion` header, a 60-second ES256 token
signed by the Workshop whose `sub` is the workspace owner's opaque Workshop user ID (never a name
or email) and whose `aud` is the connector's vendor id. Gatekeeper verifies it against
`https://<Workshop origin and path>/api/user-assertion/jwks` in its trusted-PEP `authenticate`
port, and evaluates that user; the PEP token still authenticates the connector. With
`MCP_PDP_PROTOCOL=authzen` the AuthZEN subject becomes that user, so Gatekeeper must serve its
trusted-PEP evaluation for the request to be allowed. If the Workshop cannot produce a token it was
configured to issue, the call is refused. Changing the key changes its `kid`; Gatekeeper refuses
tokens until it refetches the JWKS (cached up to five minutes).

## 2. Connect AI clients to your district

```sh
npx launch-educate-os mcp clients                    # every client
npx launch-educate-os mcp clients --client chatgpt   # one: claude, chatgpt, claude-code, vscode, cursor, generic
```

It prints the endpoint's URL (`https://<your hostname>/mcp`), checks it live, and then shows each
client's steps with the URL filled in.

### Turning it on

New installs written by `npx launch-educate-os` enable built-in Cloudflare OAuth 2.1 MCP by default.
To turn it on (or switch to strict write confirmation) on an existing install, run
`npx launch-educate-os mcp enable` and apply, which writes:

```json
"mcp": {
  "mode": "builtin",
  "origin": "https://educateos.northfield.example",
  "allowDrafts": true
}
```

If you run a district-owned **Nathan** IdP (`NATH-14` / `NATH-15`, see [ADR-0017](adr/0017-nathan-gatekeeper-attest-integration.md)), enable Nathan mode directly:

```sh
npx launch-educate-os mcp enable --mode nathan --nathan-origin https://login.northfield.example
npx launch-educate-os --config educateos-install.json
```

This writes `mode: "nathan"` to `DISTRICT_CONFIG.mcp` and adds `https://login.northfield.example/api/auth` to `additionalTrustedIssuers`:

```json
"mcp": {
  "mode": "nathan",
  "origin": "https://educateos.northfield.example",
  "nathanOrigin": "https://login.northfield.example",
  "allowDrafts": true
}
```

In Nathan mode, RFC 9728 metadata advertises `https://login.northfield.example/mcp-oauth`, access tokens are verified as `EdDSA` RFC 9068 `at+jwt` tokens under `https://login.northfield.example/api/auth`, live grant revocation is checked within 30 s (via the `NATHAN` service binding or `POST /mcp-oauth/grant`, failing closed with HTTP 503 if Nathan is unreachable), and verified scopes (`lms:read`, `lms:draft`, `lms:write`, `mcp:tools`) are intersected with any explicit per-class IF-06 delegation or bounded by the teacher's live roster standing.

#### Setting up Nathan for a district

Nathan has to know the district's `/mcp` before it will mint tokens for it. In the district's Nathan
application:

1. **Declare the scopes as permissions.** Nathan refuses any requested scope missing from the
   resource's catalog (`invalid_scope`), and EducateOS advertises `lms:read lms:draft lms:write
   mcp:tools` unless `scopes` narrows them. Declare every scope you advertise, mark `lms:write`
   sensitive, and grant them through the Nathan roles staff hold.
2. **Register the resource exactly.** The token's `aud` is the registered resource string, and
   EducateOS compares it character for character with `<origin>/mcp` (for example
   `https://educateos.northfield.example/mcp`: no trailing slash, same host and scheme).
3. **Bind the district Worker to Nathan (recommended in production).** When both Workers are in the
   same Cloudflare account, add a service binding named `NATHAN` to Nathan's `NathanVerifier`
   entrypoint, pinned to the district's Nathan application:

   ```jsonc
   "services": [
     { "binding": "NATHAN", "service": "<nathan auth worker>", "entrypoint": "NathanVerifier",
       "props": { "applicationId": "<the district's Nathan application id>" } }
   ]
   ```

   Nathan answers `mcpGrant` only for a binding whose `applicationId` owns the registered resource;
   any other binding gets `{ "active": false }` for every token, which EducateOS treats as revoked
   (401), because a binding's answer is authoritative and is not retried over HTTPS. Without the
   binding, the grant check uses `POST <nathanOrigin>/mcp-oauth/grant`, which Nathan rate-limits per
   client IP (600 a minute): districts that share egress can see 429s, which EducateOS answers as
   503 so clients retry.
4. **Keep `grantCheck` at its default in production.** `"jwt-only"` skips the live grant check and
   gives up the 30-second revocation guarantee; it is for offline tests only.

Nathan tokens are bearer tokens: EducateOS refuses a Nathan token carrying `cnf` (DPoP-bound) on
both `/mcp` and `/api`, since it checks no proof of possession for them. If Nathan's
`NATHAN_PAIRWISE_SECRET` is set, its sign-in tokens carry a pairwise `sub` while MCP tokens carry
the user's id, so link both `(issuer, subject)` pairs to the person in the directory.

If you prefer an external OAuth authorization server, supply `issuer`, `jwksUri` and `algorithms` (and optional `authorizationServer` when its RFC 8414 URL differs from the JWT `iss`):

```json
"mcp": {
  "origin": "https://educateos.northfield.example",
  "issuer": "https://id.northfield.example",
  "jwksUri": "https://id.northfield.example/jwks",
  "algorithms": ["ES256"]
}
```

By default this mode treats `/mcp` as a product under the
[delegated identity profile](product-contracts/identity.md): every token must be DPoP-bound, name
this district in `district`, carry `jti` and an `act` naming its `client_id`, live at most 300 s, and
hold the called tool's scope (`lms:read`, `lms:draft` or `lms:write`, [scopes.md](product-contracts/scopes.md)).
A token whose `sub` is its `client_id` is a service account's and is refused (403). Set
`"requireDpop": false` to accept the issuer's unbound bearer tokens as well, or `"profile": false`
for a generic issuer that mints none of the profile's claims; such tokens must still carry `jti`
and name a person.

To layer custom **Gatekeeper** Rego tool policies (and optional **Attest** `attest_presentation` challenges) on top of EducateOS's built-in FERPA/academic floor, turn on the Gatekeeper overlay:

```sh
npx launch-educate-os gatekeeper enable --origin https://gatekeeper.northfield.example --tenant northfield
npx launch-educate-os gatekeeper status     # also shown by mcp status
npx launch-educate-os gatekeeper disable
```

`enable` takes `--protocol tenant-authorize|authzen` (default `tenant-authorize`; `authzen` is
OpenID AuthZEN `/api/access/v1/evaluation`), `--action-prefix` (default `educateos.mcp`, so
Gatekeeper sees `educateos.mcp.<tool name>`) and `--timeout-ms` (100 to 10000). It writes
`gatekeeperPdp` to `DISTRICT_CONFIG` in the answers file, like `mcp enable`:

```json
"gatekeeperPdp": {
  "origin": "https://gatekeeper.northfield.example",
  "tenant": "northfield",
  "protocol": "tenant-authorize"
}
```

Gatekeeper runs only after EducateOS's own policy allows a call, and can only deny it, hold it for
approval or challenge it; an unreachable Gatekeeper refuses the call.

#### Attest agent mandates (optional)

An agent (or a sub-agent it delegates to) acting for a teacher may send an Attest
`attest.agent-mandate/v1` chain with a tool call: compact ES256 JWS strings, root first, in
`params._meta["attest.mandates"]` (the same list `@attest/mandates` `verifyPresentation` takes).
With `attestMandates` in `DISTRICT_CONFIG`, every chain is verified against the listed keys and
then intersected with the caller's verified OAuth token:

```json
"attestMandates": {
  "trustedIssuers": [
    { "issuer": "https://consent.northfield.example", "kid": "consent-1",
      "jwk": { "kty": "EC", "crv": "P-256", "x": "…", "y": "…" } },
    { "issuer": "https://assistant.example/client.json", "kid": "agent-1", "role": "delegate",
      "jwk": { "kty": "EC", "crv": "P-256", "x": "…", "y": "…" } }
  ],
  "require": false,
  "revokedDigests": []
}
```

A call is checked as: subject = the caller's principal ID, tenant = the district ID, audience =
`<origin>/mcp`, action = `educateos.mcp.<tool name>`, resource = `offering:<id>`, `school:<id>` or
`district:<id>` (the class, school or district the target belongs to), purpose =
`educateos.tool-call`, and exactly one term, `effect` (`read`, `draft`, `write`, `publish`, …).
The leaf mandate's `delegate.clientId` must equal the token's `client_id` (so it must be an
HTTPS client ID), and the token must hold every scope the call needs: `lms:read`, `lms:draft` or
`lms:write` by effect in Nathan mode, `mcp:tools` otherwise. Order: EducateOS policy, then the
mandate, then Gatekeeper, then the approval queue.

A mandate only narrows. A chain that is sent is always enforced, even with `require: false`; a
chain sent to a district without `attestMandates`, a chain on a personal `edum_*` token (no OAuth
client to bind), or any invalid, expired, revoked or untrusted chain refuses the call with
`forbidden`, recorded in the audit trail as `attest-mandate.<reason>`. With `require: true`, every
`/mcp` tool call must carry a valid chain.

**Holder key binding.** With a DPoP-bound access token from the built-in authorization server
(see [DPoP](#dpop-sender-constrained-tokens) below), the leaf mandate's `delegate.keyThumbprint`
must equal the token's `cnf.jkt`, which the request's DPoP proof proved; a mandate naming any other
key refuses as `delegate_mismatch`. With a bearer token (an OAuth client that sends no DPoP proof,
or an unbound Nathan or external-issuer token) no key is proven, so the delegate is bound by
`client_id` alone. A DPoP-bound Nathan or external-issuer token binds the key its proof proved.

**Revocation.** Every mandated call reads the district's live revocation list, so a revocation
takes effect on the next call. Revoke over the district API (as a person, over `http`):

- `POST /api/teacher/mcp/mandates/revoke` with `{ "mandate": "<compact JWS>" }`: the mandate's
  subject revokes it. The mandate itself must be shown, because only its payload says whose it is;
  its signature is not checked, since the digest commits to the payload, so a forged payload can
  only ever revoke itself. Any mandate in a chain can be revoked this way (a child keeps its
  parent's subject); revoking a parent ends every chain under it.
- `POST /api/admin/mcp/mandates/revoke` with `{ "digest": "<sha-256 hex>" }` or
  `{ "mandate": "…" }`: a district admin revokes any mandate, by digest alone if need be.
- `GET /api/admin/mcp/mandates/revocations`: a district admin lists the revocations.

The digest is `attestDocumentDigest` from `@educateos/policy` (`@attest/mandates`
`documentDigest`): lowercase SHA-256 hex over the canonical payload. Only the digest, who revoked it,
when and on which authority (`subject` or `admin`) are stored, never the mandate; a revocation is
final. Each revocation is a policy decision (`agent-mandate.subject.revoke` or
`admin.agent-mandates.manage`) recorded in the content-free audit trail with the digest as its
resource ID; another teacher's attempt is refused with `forbidden` and audited too.
`revokedDigests` in `DISTRICT_CONFIG` still works as a deployment seed beside the live list. Issue
short-lived mandates anyway. The launcher reports these settings in `gatekeeper status` but does
not edit them.

#### Decision ledger (optional)

To keep a tamper-evident, Gatekeeper GATE-12 compatible **decision ledger** of every policy
decision (ADR-0017), add `decisionLedger` to `DISTRICT_CONFIG`. It is off unless set:

```json
"decisionLedger": {
  "enabled": true,
  "sealIntervalMinutes": 60,
  "maxLeavesPerEpoch": 10000,
  "anchor": { "url": "https://anchor.northfield.example/decision-roots" }
}
```

- Every audited decision is appended as a salted hash-chain leaf in the same transaction as its
  audit row. The leaf holds only identifiers and closed vocabulary, never content.
- The hourly district job seals waiting leaves into RFC 6962 Merkle epochs once
  `sealIntervalMinutes` (60 to 10080, default 60) have passed since the last epoch, at most
  `maxLeavesPerEpoch` (1 to 10000) leaves per epoch.
- `anchor` (optional): each sealed root is POSTed to this district-owned HTTPS URL, through a
  `DECISION_ANCHOR` service binding if the Worker has one, with the `DECISION_ANCHOR_TOKEN` Worker
  secret as a bearer token if set. Anchoring never blocks sealing; a failure leaves the epoch's
  `anchor` null.
- District administrators read the latest epoch at `GET /api/admin/audit/ledger` (add
  `?correlationId=` from the decision log to list that request's ledger decision IDs) and a
  decision's inclusion proof at `GET /api/admin/audit/ledger/proofs/<decisionId>`. A third party
  verifies the proof with `verifyDecisionProof` from `@educateos/policy`, against the root read
  from your anchor.
- When the home-learning retention purge deletes family decisions, their sealed leaves are redacted
  (hashes kept, so roots still verify) and their proofs are no longer served.

`allowedOrigins` lists exact browser origins allowed to call `/mcp`; clients that send no `Origin`
header (desktop apps, editors, and services such as claude.ai and ChatGPT that call from their
servers) need none.

On a one-origin install, applying answers whose `DISTRICT_CONFIG` has `mcp` exempts `/mcp`,
`/.well-known/oauth-protected-resource`, `/.well-known/oauth-protected-resource/mcp`,
`/.well-known/oauth-authorization-server`, `/.well-known/jwks.json`, `/oauth/register`,
`/oauth/token` and `/oauth/revoke` from Cloudflare Access, while keeping `/oauth/authorize` strictly
**behind Cloudflare Access** so staff sign in with their school SSO before approving any connection.

### How sign-in works

- **Built-in Cloudflare OAuth 2.1 (default):** The district Worker publishes RFC 9728 protected
  resource metadata pointing to itself as the OAuth 2.1 authorization server (RFC 8414, RFC 7591
  Dynamic Client Registration, Client ID Metadata Documents, PKCE S256, RFC 8707 resource binding,
  RFC 9207 `iss`). When an AI client opens `/oauth/authorize`, Cloudflare Access authenticates the
  staff member with the school's IdP, the district shows a consent screen to pick scope (whole
  district, school, or individual class), access level, and expiry (up to 90 days), creates a live
  IF-06 delegation, and issues short-lived ES256 access tokens (10 min) plus rotating refresh tokens.
- **Scoped personal bearer tokens:** Staff and admins can also mint scoped `edum_*` bearer tokens in
  the Management UI (`/admin/#/mcp` or `/teach/#/mcp`) for headless CLI tools and scripts. Each token
  is bound to a real delegation, stored only as a SHA-256 digest, and revocable in one click.

#### DPoP sender-constrained tokens

The built-in authorization server supports DPoP (RFC 9449) and advertises
`dpop_signing_alg_values_supported: ["ES256"]` in its RFC 8414 metadata; the protected resource
metadata also carries `dpop_signing_alg_values_supported` and `dpop_bound_access_tokens_required`.
DPoP is optional in the MCP authorization spec, so it is each client's choice unless the district
requires it:

- A token request (`/oauth/token`, code exchange or refresh) with a `DPoP` proof header gets an
  access token bound to the proof's key (`cnf.jkt`, `token_type: "DPoP"`), and the refresh token is
  bound to the same key: every refresh must prove it (`invalid_dpop_proof` otherwise, and the
  refresh token stays usable by its holder). A token request without a proof gets a bearer token,
  as before.
- `/mcp` accepts a DPoP-bound token only as `Authorization: DPoP <token>` with a `DPoP` proof
  signed by that key whose `htm`/`htu` name this request (`POST https://<origin>/mcp`, query
  ignored), whose `ath` is the token's SHA-256, whose `iat` is at most 60 s old and at most 30 s
  ahead, and whose `jti` has not been seen before for that key (a single-use cache in the district's
  Durable Object storage). A DPoP-bound token presented as `Bearer`, or a bearer token presented as
  `DPoP`, is refused. A refusal answers `401` with `WWW-Authenticate: DPoP error="invalid_dpop_proof"`
  (or `invalid_token`) `, algs="ES256"`.
- Server-provided nonces (RFC 9449 §8, §9) are required by default. A proof without a current
  nonce is answered with a fresh one in a `DPoP-Nonce` header: `400 {"error":"use_dpop_nonce"}`
  from `/oauth/token`, or `401` with `WWW-Authenticate: DPoP error="use_dpop_nonce"` from `/mcp`.
  The client retries with a new proof carrying it. A nonce is good for 5 minutes, and a successful
  response carries a fresh `DPoP-Nonce` once the current one has less than a minute left. Nonces are
  stateless (issue time plus an HMAC under a key derived from the district's signing key, bound to
  the district and origin), so they survive restarts and another district's nonce is refused. The
  `iat` window and the `jti` cache apply as well. `DPoP-Nonce` is exposed to allowed browser origins.
  Set `"dpopNonces": false` in `DISTRICT_CONFIG.mcp` to turn them off for a DPoP client that cannot
  follow the retry.
- An authorization request may carry `dpop_jkt` (RFC 9449 §10), the thumbprint of the client's
  DPoP key. The code is then bound to that key: exchanging it without a proof by that key fails with
  `invalid_grant`.
- Set `"requireDpop": true` in `DISTRICT_CONFIG.mcp` to issue and accept only DPoP-bound OAuth
  tokens. Personal `edum_*` tokens are bearer tokens either way.
- Nathan and external issuers' DPoP-bound tokens (`cnf.jkt`) are accepted as `DPoP` with a proof by
  that key, checked like the built-in server's (method, URL, `iat` window, `ath`, single-use `jti`),
  but without server nonces. A bound token presented as `Bearer` is refused. Nathan's unbound
  tokens are accepted unless `"requireDpop": true`; an external issuer's only with
  `"requireDpop": false` or `"profile": false`.

### Who may use it and write safety

Staff only: district, school and curriculum administrators, teachers and co-teachers. Students can't
delegate, so no student can use it. Every call is evaluated against the person's live directory
standing and active delegation ceiling:

- **Reads** (directory, rosters, modules, pages, activities, assignments, submissions, feedback,
  gradebook, quizzes, discussions, announcements, resources, workspaces, planner, guidance) run
  immediately.
- **Low-risk drafts** (new draft modules, activities and quizzes; teacher-only feedback comments,
  criterion scores and quiz-item scores) run immediately when `allowDrafts: true`, or wait in the
  approval queue when `allowDrafts: false`. Nothing a student or family can see changes this way.
- **Consequential writes** (creating/updating courses/offerings/enrollments, adding or editing course
  pages, editing quizzes, publishing modules, activities, quizzes or feedback, discussion topics,
  announcements and weekly family notes, moderating posts, proposing grades) always
  wait in the Management UI approval queue (`/admin/#/mcp` or `/teach/#/mcp`). MCP can never approve
  its own requests. A client on MCP 2026-07-28 that can open links sends the teacher straight to the
  request on that page (`/teach/#/mcp/<request ID>`) and, once they decide, reports whether the change
  was applied or declined. Other clients get the same link in the tool result.
- **Human-only operations** (official grade approval/release, identity links, district-admin grants,
  delegation management, IEP/504 accommodations, audit logs, bulk exports) are never exposed over MCP.

### Per client

These are each client's own steps for a remote MCP server with OAuth; `mcp clients` prints them with
your URL. None has been run against an EducateOS district.

- **Claude** (claude.ai, Claude Desktop): Settings → Connectors → Add custom connector, with the URL.
  On Team and Enterprise an Owner adds it under Organization settings → Connectors.
- **ChatGPT**: Settings → Apps & Connectors → Advanced settings → Developer mode, then create a
  connector with the URL and OAuth.
- **Claude Code**: `claude mcp add --transport http educateos <url>`, then `/mcp` to sign in.
- **T3 Code**: Settings → Plugins → MCP plugins, install from the `packages/educateos-external-mcp`
  directory. Its `t3-plugin.json` names Northfield's `/mcp` with OAuth scope `mcp:tools`; for another
  district, copy it and change `mcpServer.transport.url`. T3 does discovery, registration, PKCE and
  refresh, and every agent session then gets the `educateos` tools.
- **VS Code**: `.vscode/mcp.json` with `{"servers": {"educateos": {"type": "http", "url": "<url>"}}}`.
- **Cursor**: `~/.cursor/mcp.json` with `{"mcpServers": {"educateos": {"url": "<url>"}}}`.
- **Anything else**: Streamable HTTP, `POST` only (no SSE; GET and DELETE are 405), MCP 2026-07-28
  (stateless: `server/discover`, the `_meta` envelope, `Mcp-Method`/`Mcp-Name` headers, URL-mode
  elicitation for approvals) or 2025-11-25 through `initialize`, JSON responses, a bearer token as
  above. The authorization server prefers Client ID Metadata Documents, still accepts dynamic client
  registration (send `application_type`), and returns `iss` on every authorization response.
