# @educateos/product-conformance

The conformance kit for the EducateOS product family's MCP contracts
([ADR-0018](../../docs/educateos/adr/0018-product-family-boundary.md) rule 5). It holds the
versioned contracts in [`docs/educateos/product-contracts/`](../../docs/educateos/product-contracts/README.md)
as data, and `runConformance`, the checks a product's MCP endpoint must pass before it claims a
contract. It covers baseLMS (`lms`), ClassCheck (`attendance`) and PlayTrek (`play`).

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
  `/mcp` (`createSchoolMcpApi` over the full LMS-lite `SchoolToolRunner`) in its generic
  protected-resource mode (`DelegatedResourceAuthority`, ADR-0017 `mode: "external"`), trusting the
  kit's test issuer, with Morgan Lee linked by principal ID and delegating to the test client. It
  pins exactly which checks pass and fail, so a change to either side shows up.
- `__tests__/reference-products.test.ts` runs the `attendance` and `play` contracts against a small
  in-test reference product (`__tests__/reference-product.ts`, served through
  `@educateos/provider-fakes`' `routeFetch`) that follows the profile and passes everything. It then
  switches each rule off in turn and shows the check that names it fails.
- `__tests__/contracts.test.ts`: staleness, the 28 `lms` tools from `tool-products.ts`, and the
  contracts' internal rules.

## Known gaps: LMS-lite against `lms-mcp` 1.0.0

LMS-lite's runtime is unchanged by this package. These are the checks it does not pass today, as
`lms-lite.test.ts` pins them, and the gaps found by reading its code that the kit cannot see.

**Failed checks**

1. **DPoP-bound tokens are refused** (`read.delegated`, `tools.names`, `tools.input-schemas`,
   `tools.read-only-hints` in a profile run). `DelegatedResourceAuthority` refuses any token with
   `cnf` and any `DPoP` presentation, because it checks no proofs. `NathanMcpAuthority` does the
   same. Only the built-in authorization server (`mode: "builtin"`) supports DPoP, and only for
   tokens it issued itself, not for tokens EducateOS exchanged for another audience. So no LMS-lite
   mode accepts a profile token.
2. **Unbound bearer tokens are accepted** (`auth.unbound-token`). DPoP is optional, and only the
   built-in mode can require it (`mcp.requireDpop`).
3. **Lifetimes up to 600 s are accepted** (`auth.overlong-lifetime`). `MAX_ACCESS_TOKEN_SECONDS` and
   `BUILTIN_ACCESS_TOKEN_SECONDS` default to 600. The profile allows 300. `DelegatedResourceAuthority`
   takes `maxLifetimeSeconds: 300`, but nothing sets it. Nathan mode already defaults to 300.
4. **The `district` claim is ignored** (`auth.other-district`). The district comes from the
   directory link of `(iss, sub)`, so a token naming another district, or none, is accepted.
5. **No per-tool scope** (`auth.missing-tool-scope`). Only the configured `requiredScopes`
   (`mcp:tools`) are checked, for the whole transport. `lms:read`, `lms:draft` and `lms:write` are not
   matched against the tool called. Nathan mode turns them into delegation actions (no write
   actions without `lms:write`/`lms:draft`/`mcp:tools`), which narrows writes but does not keep a
   token for another product out.

**Passed with bearer tokens**: the listing (all 28 tools, input schemas identical, read-only hints
right), the delegated read, and the no-token, expired, other-audience and service-account refusals.

**Not checked by the kit, found in the code**

6. `jti` is not required. `DelegatedResourceAuthority`'s required claims are
   `sub, iat, exp, client_id, scope`. RFC 9068 and the profile require `jti`.
7. `act` is not read. The service-account refusal holds because `(iss, sub)` is resolved only as a
   `person` credential, and a client's ID is not linked to anyone. There is no explicit
   `sub == client_id` rule.
8. The EducateOS side of the profile does not exist yet. The district `/token` exchange
   (`SchoolTokenAuthority.exchange`) is a narrow JSON exchange to opaque `edu_` bearer grants for the
   district's own `/mcp`. It takes no `resource` or `audience`, mints no RFC 9068 token for a
   product, and binds nothing to a key.
9. Nathan mode requires `principal_kind: "agent"` and `nathan_grant`, so it refuses profile tokens
   even without `cnf`.
10. LMS-lite's `/mcp` also lists 58 tools outside the contract (EducateOS, `lms-bridge` and directory
    tools). The contract allows extra tools, and this is expected until the spin-out.
11. Its listings carry no `outputSchema`. v1 does not require one.
