# @educateos/product-conformance

The conformance kit for the EducateOS product family's MCP contracts
([ADR-0018](../../docs/educateos/adr/0018-product-family-boundary.md) rule 5). It holds the
versioned contracts in [`docs/educateos/product-contracts/`](../../docs/educateos/product-contracts/README.md)
as data, and `runConformance`, the checks a product's MCP endpoint must pass before it claims a
contract. It covers CourseKeep (`lms`), ClassCheck (`attendance`) and PlayTrek (`play`).

The kit imports no EducateOS package at runtime. Its only dependency is `jose`. A product copies the
kit into its own test suite (or depends on it) without taking on any other product's code. The
EducateOS packages in `devDependencies` are for this package's own tests and for the schema
generator, which reads LMS-lite's routes.

This package is a library, not a deployable Worker. It has no `wrangler.jsonc`.

## Use

```ts
import { createTestIssuer, runConformance } from "@educateos/product-conformance";

// The product's staging deployment trusts this issuer's JWKS for `iss`, has the subject rostered
// as a teacher and has a delegation from them to the client.
const issuer = await createTestIssuer("https://educateos.district.example");
const report = await runConformance({
  product: "attendance",
  mcpUrl: "https://attendance.district.example/mcp",
  tokens: issuer,
  subject: { principal: "prn_example-teacher", district: "dst_example", clientId: "https://agent.district.example/client.json" },
  probes: {
    read: { tool: "get_class_attendance", arguments: { classId: "off_example", from: "2026-11-02" } },
    studentData: { tool: "get_student_attendance", arguments: { studentId: "prn_example-student", from: "2026-11-02", to: "2026-11-06" } },
  },
});
// report.conformant is true only when every check passed under the profile's DPoP binding.
```

Exports:

- `productContract(product)`, `PRODUCTS`, `OUTCOME_SCHEMA`: the contracts (tool names, scopes,
  ADR-0005 mapping, effects, approval, `autoApprovable`, student-data flags, input and output
  schemas).
- `runConformance(options)` and `CONFORMANCE_CHECKS`: the checks, and their IDs and titles.
- `createTestIssuer`, `createDpopKey`: a test issuer and DPoP keys under the
  [identity profile](../../docs/educateos/product-contracts/identity.md).
- `McpProbeClient`: the narrow MCP client the checks speak (2025-11-25, JSON or SSE answers,
  optional session, DPoP nonce retry).

## The checks

The baseline is a delegated teacher's read with a profile token: RFC 9068 `at+jwt`, `exp - iat` of
300 s, `district`, `client_id`, `act`, every product scope plus `mcp:tools`, and DPoP-bound. Every
refusal check changes exactly one thing from that baseline. If the baseline fails, a refusal shows
nothing and the check is `skip`. A token the product accepts is a `fail` either way.

| ID | Requires |
| --- | --- |
| `read.delegated` | The read probe answers `{"status": "ok"}` |
| `tools.names` | `tools/list` lists every contract tool by name (other tools are allowed and counted) |
| `tools.input-schemas` | Each listed contract tool's `inputSchema` equals the contract's (ignoring `$schema`) |
| `tools.read-only-hints` | `readOnlyHint` is true exactly for read tools |
| `auth.no-token` | 401 with `WWW-Authenticate` |
| `auth.expired` | 401 |
| `auth.other-audience` | 401 |
| `auth.overlong-lifetime` | 401 for `exp - iat` of 600 s |
| `auth.other-district` | Refused for another `district` |
| `auth.unbound-token` | 401 for a token with no `cnf` |
| `auth.missing-proof` | 401 for a DPoP-bound token sent as `Bearer` with no proof |
| `auth.missing-tool-scope` | Refused when the token has `mcp:tools` and another product's scope, but not the tool's |
| `auth.service-account` | Refused for a client-credentials token (`sub` is the client, no `act`) on the student-data probe |

`senderBinding: "bearer"` runs the same checks with unbound bearer tokens, to learn what a product
that cannot accept DPoP yet gets right. Such a run is never `conformant`.

The kit cannot see from outside whether a product re-reads its roster on each call, honours
revocation, requires DPoP nonces or refuses replayed proofs. A product tests those itself.

## District grants

CourseKeep also answers the district itself, over a service binding, for the record queries EducateOS
reads (the archive, the learner record, the export, health and grade return). Each call carries a
district grant ([identity.md](../../docs/educateos/product-contracts/identity.md), "District
grants"). `runDistrictGrantConformance` checks CourseKeep's entrypoint (`forDistrict(grant)`, in
process or over the binding's RPC stub) with grants from a `DistrictGrantSigner`: `createTestIssuer`
is one, and a second test issuer under the same URL is the untrusted key.

```ts
const signer = await createTestIssuer("https://school.district.example");
const untrusted = await createTestIssuer("https://school.district.example");
// CourseKeep trusts signer.jwks() for the issuer, and holds dst_example with prn_example-student.
const report = await runDistrictGrantConformance({
  target: env.COURSEKEEP, signer, untrusted,
  audience: "https://lms.district.example", district: "dst_example", subject: "prn_example-student",
});
```

| ID | Requires |
| --- | --- |
| `grant.queries` | Each of the 11 record read queries answers a grant naming the district and a person |
| `grant.background` | A grant naming no person is answered |
| `grant.reads-only` | No write (`importAssessment`, `importOffering`, `commit`, `put`, `delete`) answers |
| `grant.other-district`, `grant.no-district` | Refused for another district, or none |
| `grant.other-scope` | Refused unless `scope` is `lms:records.read` |
| `grant.expired`, `grant.overlong-lifetime`, `grant.no-jti` | Refused when expired, living over 300 s, or without `jti` |
| `grant.other-audience`, `grant.other-issuer` | Refused for another `aud` or `iss` |
| `grant.access-token`, `grant.untrusted-key` | Refused for `typ: at+jwt`, or a key the issuer does not publish |

`__tests__/district-grant.test.ts` runs them against `@educateos/provider-fakes`' `fakeCourseKeep` over
LMS-lite's records, which passes every check, and against a target that checks nothing.

## The schemas and the staleness check

`scripts/generate-lms-schemas.ts` writes `docs/educateos/product-contracts/schemas/lms/` from
LMS-lite's real tools. Each input schema is `z.toJSONSchema` of the tool's input schema, built by
`routeInputSchema` in `educateos-external-mcp/src/lms-tools.ts`. The script then bundles all three
products' schemas into `src/contracts.json`. `__tests__/contracts.test.ts` fails when any committed
file differs from what the script would write. To regenerate:

```sh
node scripts/generate-lms-schemas.ts          # write
node scripts/generate-lms-schemas.ts --check  # report stale files, exit 1
```

## Tests

- `__tests__/lms-lite.test.ts` runs the `lms` contract against the in-repo LMS-lite: the district
  `/mcp` (`createSchoolMcpApi` over the full LMS-lite `SchoolToolRunner`) in its protected-resource
  mode under the identity profile (`DelegatedResourceAuthority` with `profile`, ADR-0017
  `mode: "external"`, and `toolScopeCheck`, as the district Worker builds it), trusting the kit's
  test issuer, with Morgan Lee linked by principal ID and delegating to the test client. It pins
  exactly which checks pass, so a change to either side shows up: every check under DPoP, and every
  check but the two DPoP ones with bearer tokens when DPoP is made optional.
- `__tests__/reference-products.test.ts` runs the `attendance` and `play` contracts against a small
  in-test reference product (`__tests__/reference-product.ts`, served through
  `@educateos/provider-fakes`' `routeFetch`) that follows the profile and passes everything. It then
  switches each rule off in turn and shows the check that names it fails.
- `__tests__/contracts.test.ts`: staleness, the 28 `lms` tools from `tool-products.ts`, and the
  contracts' internal rules.

## Known gaps: LMS-lite against `lms-mcp` 1.0.0

LMS-lite's district `/mcp` in external mode passes every check, DPoP included, and
`lms-lite.test.ts` expects the report to be `conformant`. External mode is a profile resource by
default (`DISTRICT_CONFIG.mcp.profile`, true unless set false). In it the `/mcp`:

- accepts DPoP-bound tokens (RFC 9449), checking the proof's `htm`, `htu`, `iat` window, `ath`,
  key against `cnf.jkt`, and single-use `jti` (claimed in the district's OAuth storage, the
  replay cache the built-in mode uses), and requires them unless `requireDpop: false`;
- caps lifetimes at 300 s, and requires `jti`, a `district` naming this district, and an `act`
  naming the client;
- refuses service-account tokens with 403: `sub == client_id`, no `act`, or an `act` naming anyone
  else;
- checks each tool's scope by its product and effect (`lms:read`, `lms:draft`, `lms:write`).
  `mcp:tools` alone, or another product's scope, opens nothing.

What remains was found by reading the code. The kit cannot see it.

1. **Only external mode is a profile resource.** The built-in mode's own tokens carry `mcp:tools`
   alone, live up to 600 s (`BUILTIN_ACCESS_TOKEN_SECONDS`), and are DPoP-bound only with
   `requireDpop`. Riverbend's demo district relies on that. Nathan mode accepts a DPoP-bound Nathan
   token as `DPoP` with a proof, but takes Nathan's bearer tokens unless `requireDpop: true`, and
   staging relies on them. It checks no `district` or `jti` and no per-tool scope (its scope bridge
   lets `mcp:tools` write). Neither mode is meant to receive profile tokens.
2. **No server nonces outside the built-in mode.** External and Nathan modes check proofs but send
   no `DPoP-Nonce`, which the profile says they SHOULD. Replay is bounded by the single-use `jti`
   cache and the 60 s `iat` window.
3. **Service accounts are refused on every tool**, not only on student-data tools. The district
   `/mcp` acts only for a delegating person, so a service account has nothing it could call.
4. **EducateOS's side of the profile is closed for ClassCheck, PlayTrek and xAPI, but not for LMS.**
   The built-in authorization server's `/oauth/token` now performs the RFC 8693 exchange (7d6828ed).
   A DPoP-proved district access token, its client ID and an exact consented product resource from
   `DISTRICT_CONFIG.mcp.productAudiences` yield an RFC 9068 `at+jwt` after the delegation and policy
   checks. That token has `aud` set to the product, `district`, `act`, `jti`, `cnf.jkt` and a lifetime
   of at most 300 s. `mcp-shared` exchanges the grant and signs each pinned product request with the
   account's own DPoP key (9e6564c5). But `productAudiences` has no `lms` entry and its scopes include
   no `lms:*`, so EducateOS cannot yet mint an `lms-mcp` token for a spun-out CourseKeep. The exchange
   also runs only in built-in mode, and is off when Attest mandates are required.
5. Nathan mode requires `principal_kind: "agent"` and `nathan_grant`, so it refuses profile tokens
   whatever their binding.
6. LMS-lite's `/mcp` also lists 58 tools outside the contract (EducateOS, `lms-bridge` and directory
   tools). The contract allows extra tools, and this is expected until the spin-out. EducateOS
   defines no scopes of its own yet, so these tools are held to the same `lms:*` levels by effect
   that ADR-0017 named.
7. Its listings carry no `outputSchema`. v1 does not require one.
