# The delegated identity profile

- Version: 1.1.0 (1.1.0 adds §9, district grants)
- Applies to: every product MCP server in the family (CourseKeep, ClassCheck, PlayTrek), and to
  EducateOS when it calls one; §9 to CourseKeep's service-binding entrypoint
- Builds on: [ADR-0003](../adr/0003-principal-identity.md) (principal identity),
  [ADR-0017](../adr/0017-nathan-gatekeeper-attest-integration.md) (RFC 9068 tokens, DPoP, mandates,
  live revocation, IF-06 delegations), [ADR-0018](../adr/0018-product-family-boundary.md) rule 2

ADR-0018 rule 2 says every MCP call carries a person. This profile says how. EducateOS is the
authorization server. It knows the person (identity, roster, policy, and the delegations a person
has given to an agent). A product is an OAuth protected resource that accepts short-lived,
sender-bound tokens EducateOS mints for one person, one client and one product.

The key words MUST, MUST NOT, SHOULD and MAY are used as in RFC 2119.

## 1. The flow

```text
 agent / AI workspace         EducateOS (district origin)                 product (e.g. CourseKeep)
        |                              |                                          |
        |  call a product tool ------> | policy engine allows the call            |
        |                              | for the signed-in principal              |
        |                              | (gatekeeper-mcp, ADR-0018 rule 2)        |
        |                              |                                          |
        |       RFC 8693 token exchange at EducateOS's token endpoint             |
        |       subject_token = the principal's EducateOS session or access token |
        |       audience/resource = https://<product>/mcp, DPoP proof             |
        |                              |                                          |
        |     <-- RFC 9068 at+jwt, aud = product, cnf.jkt, exp <= 300 s           |
        |                              |                                          |
        |  POST https://<product>/mcp   Authorization: DPoP <token>, DPoP: <proof> -->
        |                              |                     verify token + proof |
        |                              |                     resolve (iss, sub)   |
        |                              |                     check scope, roster  |
```

1. **Token exchange (RFC 8693).** The caller, which is EducateOS's `gatekeeper-mcp` or an outside
   client the person delegated to, asks EducateOS's token endpoint for a token for the product:
   - `grant_type=urn:ietf:params:oauth:grant-type:token-exchange`
   - `subject_token`: the principal's own EducateOS token (`subject_token_type`
     `urn:ietf:params:oauth:token-type:access_token` or `...:jwt`)
   - `resource` (RFC 8707) and/or `audience`: the product's MCP URL, exactly
   - `scope`: the product scopes needed ([scopes.md](scopes.md)), never more than the subject
     token and the person's delegation allow
   - a `DPoP` header with a proof by the caller's key (RFC 9449 §5)

   EducateOS issues a token only after its own policy engine allows the call. The token is for that
   person, that client and that product, and its scope is the intersection of what was asked, the
   person's IF-06 delegation to the client, and any Attest mandate chain (ADR-0017 §3). The response
   has `issued_token_type` `urn:ietf:params:oauth:token-type:access_token` and `token_type` `DPoP`.
2. **The call.** The caller presents the token as `Authorization: DPoP <token>` with a fresh proof
   for that request (RFC 9449 §7).
3. **Verification.** The product verifies the token and proof (§3, §4), resolves the person
   (§2), and authorizes the tool call against its own records and scopes.

## 2. Who the token names

| Claim | Rule |
| --- | --- |
| `iss` | The district's EducateOS issuer (its origin, ADR-0014). A product trusts exactly the issuers its installation is configured with, with keys from configured JWKS URLs, never from a token header. |
| `sub` | The person's EducateOS principal ID (for example `prn_example-teacher`). It is meaningful only with `iss`: the pair `(iss, sub)` is the **issuer-qualified principal**, and a product keys every person on that pair. It MUST NOT be an email, a name or a login. |
| `district` | The EducateOS district ID. A product installed for one district MUST refuse a token naming another, or naming none. |
| `client_id` | The OAuth client acting for the person (RFC 9068 §2.2). |
| `act` | RFC 8693 §4.1: `{"sub": "<client_id>"}`, the actor. Present on every delegated token. |

A token carries **no** roles, grades, names, emails or group memberships. A product decides what
the person may do from its own roster (rostered from EducateOS over OneRoster, ADR-0018 rule 3) and
its own policy, exactly as EducateOS never reads a token's `roles` (ADR-0017 §1).

## 3. The access token (RFC 9068)

A product MUST refuse a token unless all of these hold:

- The JWS header `typ` is `at+jwt`. The algorithm is asymmetric and one the product allows
  (`EdDSA` or `ES256`). The signature verifies under the configured issuer's keys.
- `iss` is a configured issuer, compared exactly.
- `aud` is exactly the product's MCP URL. A single string or an array of exactly one element
  (RFC 8707). A token for several audiences is replayable at each of them and is refused.
- `exp`, `iat` and `jti` are present. The token is unexpired (allowing at most 30 s of clock skew),
  `iat` is not in the future beyond that skew, and **`exp - iat <= 300`**.
- `sub`, `client_id`, `scope` and `district` are present, and `district` is the product's district.
- `scope` includes `mcp:tools` and the called tool's scope.
- `cnf.jkt` is present (§4).

## 4. Sender binding (DPoP, RFC 9449)

Every token is bound to the caller's key. A product MUST:

- accept the token only as `Authorization: DPoP <token>`. A bound token presented as `Bearer`, or
  a token without `cnf.jkt`, is refused with 401.
- verify the `DPoP` proof on every request: `typ: dpop+jwt`; an asymmetric `alg`; a public `jwk`
  header whose RFC 7638 thumbprint equals `cnf.jkt`; `htm` and `htu` equal to this request's method
  and URL (without query and fragment); `ath` equal to the base64url SHA-256 of the token; `iat`
  within 60 s; and a `jti` not seen before for that key while the proof could still be accepted.
- SHOULD require a server-provided nonce (RFC 9449 §8, `use_dpop_nonce`) and advertise
  `dpop_signing_alg_values_supported` and `dpop_bound_access_tokens_required: true` in its RFC 9728
  protected resource metadata.

The proven key is also what an Attest agent mandate's leaf delegate is bound to (ADR-0017 §3), so a
product that checks mandates checks them against the key it verified.

## 5. Service accounts never read student data

A token from the client-credentials grant names no person. Under RFC 9068 §2.2 its `sub` is the
client itself. A product MUST treat a token as a **service-account token** when its `sub` equals its
`client_id`, when it has no `act`, or when `(iss, sub)` does not resolve to an active person in the
product's roster. A product MUST refuse a service-account token on every tool its contract marks
*student data*, with 401, 403 or a `forbidden` outcome, whatever its scopes say. A product MAY accept
one on tools that touch no student data (for example a catalog of activities), and SHOULD log each
such call.

## 6. Live revocation

A 300-second lifetime bounds how long a stolen token is useful. Revocation also takes effect
sooner:

- **At EducateOS.** EducateOS checks the person's standing, their IF-06 delegation to the client,
  and the Attest mandate status (ADR-0017 §3: a revoked mandate digest is refused on its next use)
  before every exchange. A revoked delegation or mandate gets no new token.
- **At the product.** A product MUST re-resolve `(iss, sub)` against its current roster on every
  request, so a person EducateOS deactivated or unrostered over OneRoster stops at once. A product
  that keeps its own copy of delegations or mandates (as LMS-lite does today) MUST read it on every
  call. A product MUST NOT cache a positive token decision for longer than 30 seconds (the same
  bound as ADR-0017's Nathan grant cache).
- A product MAY offer token introspection (RFC 7662) to EducateOS. This profile does not require it.

## 7. Errors

| Situation | Answer |
| --- | --- |
| No token, malformed token, bad signature, wrong `iss` or `aud`, expired, too long-lived, no `cnf`, a bad or missing proof | `401` with `WWW-Authenticate: DPoP error="invalid_token"` (or `invalid_dpop_proof`, or `use_dpop_nonce` with a `DPoP-Nonce` header), and `resource_metadata` pointing at the RFC 9728 document |
| Another district, or a person not in the product's roster | `401 invalid_token` |
| Missing tool scope | `403` with `error="insufficient_scope"`, or a `forbidden` tool outcome |
| Service-account token on a student-data tool | `403`, or a `forbidden` tool outcome |
| The issuer's keys or the product's roster store are unreachable | `503` with `Retry-After`, never a pass |

The answer never says which person a token named or which record exists.

## 8. What the kit checks

`runConformance` presents a delegated baseline token and one variant per rule (`auth.expired`,
`auth.other-audience`, `auth.overlong-lifetime`, `auth.other-district`, `auth.unbound-token`,
`auth.missing-proof`, `auth.missing-tool-scope`, `auth.service-account`, and no token at all). Each
variant differs from the baseline in exactly that one respect. It cannot check revocation, nonces or
proof replay from outside. A product covers those in its own tests.

## 9. District grants

The profile above is for a person's client calling a product. A district also calls CourseKeep
itself, for the course records EducateOS reads: a student's archive and learner record, the
whole-district export, health counts, grade return and the screening log
([ADR-0018](../adr/0018-product-family-boundary.md), amendment 3). It calls over a Cloudflare service
binding to CourseKeep's `WorkerEntrypoint`, in the district's own account. **The binding is the
transport, not the credential.** Every call carries a district grant. No shared service secret is
used.

### The call

`forDistrict(grant)` returns an RPC target whose methods are exactly the record read queries of
EducateOS's `LmsRecords` (`packages/educateos-district-app/src/lms-provider.ts`):
`studentSubmissions`, `studentGradeVersions`, `officialGradeVersion`, `counts`, `assignmentOffering`,
`submissionOwner`, `assignmentsIn`, `courseOutline`, `discussionBoards`, `exportAssessment` and
`exportOffering`, with the same arguments and results. Nothing else is reachable under a grant.
EducateOS mints a fresh grant for every call and releases the target after it.

### The grant

A JWS the district signs with the key that signs its access tokens (§3), published at
`<district origin>/.well-known/jwks.json`. Header:

| Field | Rule |
| --- | --- |
| `typ` | `district-grant+jwt`. An `at+jwt` access token is never a grant. |
| `alg` | `EdDSA` or `ES256` |
| `kid` | Present, naming a key in the issuer's JWKS |

Claims:

| Claim | Rule |
| --- | --- |
| `iss` | The district's EducateOS issuer, its origin, compared exactly. |
| `aud` | CourseKeep's configured URL, exactly one. |
| `district` | The district ID. CourseKeep holds one district and refuses any other, or none. |
| `scope` | Exactly `lms:records.read`. |
| `sub` | The principal ID of the person the call acts for: the administrator exporting, the student taking their archive, the teacher whose tool call needs a lookup. Absent only for background jobs. CourseKeep checks that person against its own records. |
| `iat`, `exp` | `exp - iat <= 300` (EducateOS mints 60 s). Unexpired, allowing 30 s of skew; `iat` not in the future beyond it. |
| `jti` | Present and unique. |

CourseKeep MUST verify the signature against the district issuer's JWKS, fetched from its configured
URL and never from the grant, and MUST refuse a grant that breaks any rule above. A refused grant
answers no query. The refusal never says which record exists.

### What EducateOS does

- `DISTRICT_CONFIG.lms` chooses the LMS: absent or `{"provider": "lms-lite"}`, the built-in
  LMS-lite; `{"provider": "coursekeep", "url": "<CourseKeep URL>"}`, CourseKeep over the Worker's `COURSEKEEP`
  service binding. Without the binding the district stays on LMS-lite and logs
  `district.lms.coursekeep-unbound`. `coursekeep` needs the built-in `mcp` issuer, whose key signs the
  grants.
- A call made for a person names them. Only background reads (the demo seeding, the district
  import's comparison, and grade return's approval lookup, whose store is keyed by the grade alone)
  name no one.
- The whole-district import restores into LMS-lite only. With CourseKeep it is refused.

### What the kit checks

`runDistrictGrantConformance` (`@educateos/product-conformance`) presents a baseline grant and one
variant per rule (`grant.other-district`, `grant.no-district`, `grant.other-scope`, `grant.expired`,
`grant.overlong-lifetime`, `grant.no-jti`, `grant.other-audience`, `grant.other-issuer`,
`grant.access-token`, `grant.untrusted-key`). It also checks that every record query answers the
baseline (`grant.queries`), that a grant without a person is answered (`grant.background`), and that
no write is (`grant.reads-only`).

## A person's client calling CourseKeep

In the built-in configuration, `DISTRICT_CONFIG.mcp.productAudiences.lms` is CourseKeep's `/mcp` URL.
The token exchange in §1 then mints CourseKeep tokens with the `lms:read`, `lms:draft` and `lms:write`
scopes ([scopes.md](scopes.md)), each only within the person's delegation: `lms:draft` needs its
`create` and `review` actions, `lms:write` its `create` and `update`, and every `lms` token needs the
`course-content` and `submission` kinds. `offeringBoundProducts` may include `lms` once the deployed
CourseKeep enforces `educateos_offering` on every tool.

## Built-in district issuer configuration

In the built-in MCP configuration under `DISTRICT_CONFIG.mcp`, set `productAudiences` to the product endpoints approved by the district. The supported keys are `classcheck`, `playtrek`, `xapi` and `lms` (CourseKeep). Each value is the exact HTTPS MCP resource URL. For Riverbend's xAPI receiver the audience is `https://xapi-riverbend.educateos.io/mcp`. Deployments requiring Attest mandate chains leave exchange disabled until the issuer can verify a chain for that product.

1. Register the client at the district's `/oauth/register`, or use its supported HTTPS client metadata document. Start PKCE S256 authorization at `/oauth/authorize` with `resource=<district-origin>/mcp` and the scopes needed, such as `mcp:tools statements/read`. The person signs in through district Access, selects the IF-06 delegation scope and approves the consent screen.
2. Exchange the code at `/oauth/token`, presenting a DPoP proof from the client's key. Retain the district access and refresh tokens. Both grants support the server's `DPoP-Nonce` challenge.
3. POST the RFC 8693 grant from section 1 to the same token endpoint, supplying that access token as the subject token, its original client ID, the exact approved product resource, requested scope and a fresh token-endpoint proof from the same key. The returned product token lasts up to 300 seconds and cannot outlive its subject token or delegation.
4. Present the product token using the DPoP scheme and a fresh proof over the product request. The xAPI receiver must enforce a signed `educateos_offering` claim by restricting every read to that exact class. The issuer can issue xAPI tokens for district and single-offering delegations. For a deployed ClassCheck or PlayTrek version verified to enforce that same restriction on every tool, enable the product in `DISTRICT_CONFIG.mcp.offeringBoundProducts` (an array of `classcheck`, `playtrek` and/or `lms`). Otherwise those products require a whole-district delegation. School-scoped delegations are refused.

The issuer grants only scopes explicitly requested at consent, approved for that product, and allowed by the live delegation ceiling and policy decision. Product grants are optional per district. Existing district-only access tokens need new consent before exchange.
