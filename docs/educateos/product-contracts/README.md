# EducateOS product contracts, v1

These documents are the contracts between EducateOS and the other products of the family that
[ADR-0018](../adr/0018-product-family-boundary.md) describes: **baseLMS** (placeholder name; course
delivery and the official gradebook, today's built-in LMS-lite), **ClassCheck** (attendance) and
**PlayTrek** (game-based learning). They are rule 5 of that ADR: *contracts are copies, not code*. A
product never imports another product's packages. Each product copies the parts of these documents
it implements, and proves it implements them by passing the conformance kit,
[`@educateos/product-conformance`](../../../packages/educateos-product-conformance/README.md).

MCP is for agents. Launch, sign-in, rosters and grade return use the education standards
(LTI 1.3, OIDC, OneRoster 1.2 with EducateOS as the provider, LTI AGS), which these documents do not
repeat (ADR-0018 rule 1). The contracts cover what the standards leave open: who an agent's call
acts for, which tools each product offers to agents, and the shape of the events products send.

## The documents

| Document | Version | What it fixes |
| --- | --- | --- |
| [identity.md](identity.md) | 1.1.0 | The delegated identity profile: how an EducateOS principal's call reaches a product, the token's claims, sender binding, revocation, and the refusal of service accounts on student data; and the district grants a district's own record queries to baseLMS carry |
| [scopes.md](scopes.md) | 1.0.0 | The scope vocabulary of each product, mapped to ADR-0005 actions, kinds and classifications |
| [lms-mcp.md](lms-mcp.md) | 1.1.0 | baseLMS's MCP tools: the 28 `lms` tools of LMS-lite, names kept |
| [attendance-mcp.md](attendance-mcp.md) | 1.0.0 | ClassCheck's MCP tools |
| [play-mcp.md](play-mcp.md) | 1.0.0 | PlayTrek's MCP tools |
| [events.md](events.md) | 1.0.0 | xAPI profiles for attendance marks and play evidence |
| [schemas/](schemas/) | per tool contract | JSON Schemas (draft 2020-12) of every tool's input and output, each product's machine-readable manifest (`schemas/<product>/tools.json`), and the shared result envelope (`schemas/outcome.json`) |

`schemas/<product>/tools.json` is the authoritative form of a tool contract. The tables in the
Markdown documents are a readable copy of it.

### Where the schemas come from

- **lms**: generated. `packages/educateos-product-conformance/scripts/generate-lms-schemas.ts`
  builds LMS-lite's tools from a seeded in-memory district and writes `z.toJSONSchema` of each tool's
  input schema, which LMS-lite merges from the route's params, query and body
  (`routeInputSchema` in `packages/educateos-external-mcp/src/lms-tools.ts`). The input schemas are
  therefore exactly what LMS-lite's `tools/list` serves. The output schemas are deliberately
  unconstrained in v1 (an empty schema with a description), because the route responses are large and
  still changing. A later minor version may narrow them.
- **attendance** and **play**: written by hand, with complete input and output schemas.
- The kit's test fails when a committed file differs from what the script would write. After
  changing an LMS route or a hand-written schema, run
  `node scripts/generate-lms-schemas.ts` in the kit package.

## Common rules for every MCP contract

1. **Transport.** A product serves MCP over Streamable HTTP at one URL, which is the token audience.
   It serves protocol `2025-11-25` (statelessly or with a session) and may serve `2026-07-28`.
2. **Every call carries a person** under [identity.md](identity.md). A product authenticates every
   request, listings included, and never caches an authorization decision past the token's checks.
3. **Scopes.** A token needs the transport scope `mcp:tools` and the tool's own scope
   ([scopes.md](scopes.md)). A scope only opens the door. The product still authorizes each record
   against its own roster and policy.
4. **Names and schemas.** A product lists every tool of its contract under the contract's name,
   with the contract's input schema, member for member. It may word its own descriptions, and it may
   list other tools. The input schema is strict (`additionalProperties: false`): an argument the
   contract does not name is refused, never ignored.
5. **`readOnlyHint`** is `true` exactly for read tools. It is display metadata, never authorization.
6. **The result envelope.** A tool result's `structuredContent` (and the JSON in its text content)
   is one of the three outcomes in [`schemas/outcome.json`](schemas/outcome.json):
   `{"status": "ok", "value": ...}` where `value` matches the tool's output schema;
   `{"status": "approval-required", "approvalId": ..., "needs": ..., "decideAt"?: ...}` when a person
   must decide first; or `{"status": "error", "error": {"code", "message"}}`, with `isError: true`.
   LMS-lite answers this way today.
7. **Refusals.** A missing, malformed, expired, mis-addressed or unbound token gets HTTP 401 with a
   `WWW-Authenticate` challenge (RFC 6750 §3, RFC 9449 §7.1). A good token that may not do what it
   asks gets HTTP 403 (`insufficient_scope`), or a tool outcome with error code `forbidden` (or
   `unauthenticated`). A record the caller may not know exists answers `not-found` (ADR-0005 §6).
8. **Teacher approval.** A tool marked *teacher approval: yes* never takes effect from the MCP call.
   It answers `approval-required`, and a teacher approves it in the product's own interface, never
   over MCP. *Only if the district disallows drafts* means a draft (seen only by its author) runs at
   once where the district allows drafts and waits for approval where it does not. A score from
   auto-grading, PlayTrek or an evaluator is never official until a teacher approves it
   (ADR-0018 rule 4).
9. **`autoApprovable`** is the Workshop's verdict on the same action (the `write-gatekeeper` skill's
   opt-out policy): whether a user's auto-apply rule may submit it from the Workshop without asking.
   It never overrides rule 8. The product still queues a *teacher approval: yes* call. Reads have no
   verdict, because they are observations, not actions.
10. **Student data.** A tool marked *student data* reads or changes a student's records. A
    product refuses it to a service-account token ([identity.md](identity.md) §5).
11. **Identifiers.** People are named by their EducateOS principal ID, classes by their EducateOS
    offering ID (both are the OneRoster `sourcedId`s EducateOS publishes). A contract never carries a
    name or an email where an ID will do.

## Versioning

Each document and each tool manifest has its own [semver](https://semver.org/) version.

- **Patch** (1.0.x): wording and examples. No implementation changes.
- **Minor** (1.x.0): additions an existing conforming product still satisfies or can ignore. Examples:
  a new optional input member, a new tool, a narrower output schema that today's outputs already
  satisfy, a new optional claim, or a new event extension.
- **Major** (x.0.0): anything that can break a conforming product or its callers. Examples: a renamed
  or removed tool, a new required input member, a changed scope, a stricter token rule, or a removed
  output member.

A change to a contract changes the document, the schemas and the kit in one pull request, and the
document's version line. Major versions live side by side under a new directory (`v2/`) for at least
one school year, so a district can upgrade products one at a time.

## Claiming conformance

A product claims a contract version when:

1. Its staging deployment trusts a test issuer (`createTestIssuer` in the kit, or a staging EducateOS
   issuer) and has the conformance subject rostered as a teacher with a delegation to the test client.
2. `runConformance({ product, mcpUrl, tokens, subject, probes })` against that deployment reports
   `conformant: true`. That means every check passed, none was skipped, and the run used the
   profile's DPoP binding.
3. Its release notes name the contract and version it passed (for example `lms-mcp 1.0.0`) and the
   kit version that checked it.

A run against a fake proves only that the kit and the fake agree. Conformance is claimed against a
real deployment of the product.
