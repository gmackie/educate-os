# MCP shared

The protocol client, policy decisions, and stateful machinery common to the two MCP-speaking
gatekeepers. Not a Worker: a library both of them import.

| Package | Endpoint comes from | Grant is scoped to |
| --- | --- | --- |
| [`gatekeeper-mcp`](../gatekeeper-mcp/README.md) | a user pastes a URL | the whole server, or named tools |
| [`gatekeeper-mcp-portal`](../gatekeeper-mcp-portal/README.md) | a deployment var, `MCP_PORTAL_URL` | one upstream server behind the portal, or named tools |

Code lives here when two copies of it would eventually disagree and the disagreement would be a
security bug: tool classification, the scope grammar, the OAuth lifecycle, the approval-queue
wiring. A Worker's own vendor entrypoint, Durable Object classes and migrations, `Env`, connect
form, and configurator UI stay in the connector. Where a connector must vary shared behaviour it
does so through a named hook (`staticToken`, `mintAccount`), not a private copy.

## Modules

| Module | Purpose |
| --- | --- |
| `client` | Bounded Streamable HTTP transport (`initialize`, `tools/list`, `tools/call`) using official MCP wire types |
| `oauth` | Small adapter around the official MCP client's OAuth errors and token revocation gap |
| `tools` | The trust boundary: read/action classification, auto-approval eligibility, approval prompts, catalog fingerprinting |
| `schema-to-ts` | JSON Schema to TypeScript, strict `callTool` overloads plus progressive discovery |
| `session-methods` | Installs those methods at runtime, so the generated types are not a fiction |
| `tool-search` | The one query matcher every catalog search uses, so a query cannot mean two things |
| `portal` | Gateway detection, tool-name to upstream-server mapping, server listing |
| `scope` | The resource-URL scope grammar, and the check every call passes through |
| `endpoint` | Validation and host blocklist for a user-supplied endpoint |
| `fetch` | Every outbound request; redirects are followed by hand and each hop re-checked, including SDK OAuth fetches |
| `account` | Durable Object base and persisted SDK OAuth state: connect, refresh, revocation |
| `facet` | Common session, catalog, action, and sharing behavior for connector-owned Durable Object facets |
| `catalog` | One binding's tool list: fetched, cached, scoped to the grant, classified; plus the cache for tools hydrated past that list |
| `connection` | `withClient` — transport sessions, retries, credential-expiry reporting |
| `action-store` | Staged to applied/rejected/failed, with a bound on what is retained and a claim so one approval is never sent twice |
| `session` | The Gadget-facing capability, and the one path every tool call takes |
| `sharing-policy` | The owner-only sharing rule |
| `html` | The connect-flow pages, so both connectors look like one product |
| `http` | Base-path, OAuth callback, and connect-link routing shared by both Workers |
| `log` | The field vocabulary both connectors log against |
| `pdp` | Optional, administrator-configured Gatekeeper PDP check that can only narrow a tool call |
| `user` | The common account description, revocation, and reconnect lifecycle |
| `util` | Hex encoding, host extraction, binding-name slugs; no policy |
| `types.d.ts` | Base types prepended to every generated per-server `.d.ts` |

Nothing outside `tools.ts` reads a tool's `annotations`.

## Trust tiers

A tier governs how far a server's own claims about its tools are believed. MCP's own guidance is
that a client must treat tool annotations as untrusted unless they come from a trusted server, and
the tier is where this deployment records which servers those are. It is named by provenance, is
deployment configuration rather than account state, and is read at each point of use so withdrawing
it takes effect at once.

- **`byo`** — a user typed the URL in. `readOnlyHint` classifies reads; nothing the server says can
  auto-apply a write.
- **`vetted`** — a deployment has asserted this endpoint's annotations can be relied on, so
  `destructiveHint: false` plus `idempotentHint: true` may drive auto-approval. Configuring an
  endpoint is not by itself enough to earn this: a portal aggregates upstream servers whose
  annotations the administrator never saw, which is why `gatekeeper-mcp-portal` defaults to `byo`
  and requires `MCP_PORTAL_TRUST_ANNOTATIONS=true`.

Honouring `readOnlyHint` on `byo` is a tradeoff, not a free win: a tool the server mislabels runs
with no approval, where an unlabelled one would have been queued. It is accepted because prompting
on every read makes the connector unusable for its main purpose, and because the owner chose to
connect the server. Auto-applying a write is not accepted on those terms.

Annotations are optional in MCP and most servers publish none. Every hint is compared with
`=== true` or `=== false`, so an unannotated tool is an action, needs approval, and can never
auto-apply, on either tier. That matches the spec's own defaults (`readOnlyHint: false`,
`destructiveHint: true`, `idempotentHint: false`).

Neither tier can be shared. A Gadget bound to any MCP endpoint is shared with nobody beyond the
account it reads with, for reasons unrelated to provenance — see
[`sharing-policy.ts`](src/sharing-policy.ts). Each connector declares, through
`McpSessionHost.observationSubresources`, what every read the session makes reports as
`subresources`: the portal connector its upstream server (`server/<upstreamServerId>`), which its
`verifyObserverAccess()`, like its `addObserver()`, grants only to the account the binding reads
with; the bare connector its server (`server/<serverId>`, the binding's display slug), which its
`verifyObserverAccess()` grants to nobody, while its `addObserver()` still refuses everyone for
reads made before they reported it.

What an account records instead of a tier is `provenance`, `"user"` or `"deployment"`, settled when
it connects. Provenance decides whether a server may rename itself over an administrator's chosen
label in an approval prompt, which is a question that should not move when an annotation setting
does.

## Outbound policy (optional)

A deployment may have a Gatekeeper policy decision point (PDP) check every tool call before it
runs ([`pdp.ts`](src/pdp.ts), ADR-0017). It is off unless an administrator sets the `MCP_PDP_*`
variables on the connector Worker (see either connector's `cloudflare.config.ts`); unset, nothing is
asked and behaviour is exactly as described above. A connector never turns it on for itself.

The PDP can only narrow what `tools.ts` decided:

| Verdict | Effect |
| --- | --- |
| `allow` | As without a policy: a read runs, a write is queued. |
| `deny` | The call is refused with an error naming the decision; nothing is sent or queued. |
| `challenge` / `approval_required` | The call is queued even if read-only, and submitted with `autoApprovable: false`. |
| anything else | Refused: other challenges (MFA, Attest) have no channel here, and `indeterminate`, timeouts, non-200 replies, redirects, malformed replies, unfulfillable obligations, and a partial or invalid configuration all fail closed. |

It is asked twice for a queued call: in `callTool`, so a refused call never waits in the queue, and
again in `applyAction` after the claim and before sending, since policy can change while a call
waits. At apply time `require-approval` is met only by a call submitted with `autoApprovable: false`
(a person approved it); one that could have been auto-approved is refused unsent. A refusal at apply
time leaves the action `failed` but retryable, since nothing reached the server.

What is sent: action `<prefix>.<tool name>` (default prefix `workshop.mcp`; Gatekeeper action key
grammar, so a tool name it cannot represent is refused rather than renamed), resource
`mcp:<host><path>` of the endpoint (no query or fragment), and purpose `mcp.tool.read` or
`mcp.tool.write`. Never the tool's arguments; they are not logged either.

Who is asked about: the Worker's own PEP credential (`MCP_PDP_TOKEN`) always authenticates the
request, since Gatekeeper's decision endpoints take identity only from a verified credential. When
the Workshop also issues this connector *user assertions* (`ApprovalQueue.getUserAssertion()`;
the backend's `USER_ASSERTION_SIGNING_KEY` and `USER_ASSERTION_AUDIENCES`, which must list this
connector's vendor id), each request carries a fresh one in the `workshop-user-assertion` header:
an ES256 JWS, valid for 60 seconds, whose `sub` is the opaque Workshop ID of the workspace's owner
and whose `aud` is the vendor id, verifiable against the Workshop's JWKS at
`<PUBLIC_BASE_URL><PUBLIC_BASE_PATH>/api/user-assertion/jwks`. It names a user; it authorizes
nothing. The `callTool` check fetches one from the session's queue, and the `applyAction` check
uses the one the Workshop passes `applyAction`. A Workshop that fails to give one refuses the call,
as does a malformed one; a Workshop that issues none to this vendor leaves the request exactly as
without this feature.

- `tenant-authorize`: the body is unchanged (Gatekeeper accepts no subject in it). A Gatekeeper that
  is to decide per user must verify the header in its trusted-PEP `authenticate` port (see
  Gatekeeper's `docs/authzen-trusted-pep.md`); one that ignores it decides for the PEP principal,
  as before.
- `authzen`: the subject becomes `{type: "user", id: <sub>}`, so the request needs Gatekeeper's
  trusted-PEP evaluation facade, which binds the represented subject to a verified delegation. Its
  self-evaluation profile refuses a subject other than the caller, which fails closed.

The header is never logged. Without assertions, write policy against the deployment principal, per
tool and per server.

Protocols: Gatekeeper's `POST /api/tenants/:tenant/authorize` (default), or OpenID AuthZEN 1.0
`POST /api/access/v1/evaluation` (`MCP_PDP_PROTOCOL=authzen`, with `MCP_PDP_AUTHZEN_SUBJECT`),
whose boolean has no approval outcome. The client is a narrow reimplementation of
`@educateos/policy`'s inbound overlay rather than a dependency on it, which would tie this generic
library to EducateOS district contracts.

## Applying an approved call

The guarantee is *at most once*, not exactly once. MCP has no idempotency key that would make a
repeated call harmless and no inverse operation that would undo one, so where the two conflict the
store prefers losing a result over repeating a write.

An approval is claimed in storage before the call is sent, which is what stops two concurrent
`applyAction` calls from both reaching the server. Once the call returns, the record is settled in
its own small write *before* the result is attached, so nothing about handling a server-controlled
payload — normalizing it, encoding it, or finding it too large for the Durable Object to store — can
lose the fact that the write already happened.

Failures are split by what the server is known to have done, because that is not something the
caller can work out afterwards. Only a `401` or `403` proves the tool was refused before dispatch.
Generic HTTP and JSON-RPC errors, dropped connections, malformed replies, and oversized bodies all
leave the outcome unknown; those are closed as failed and **not** retryable, since the request may
already have been carried out. The classification (`callMayHaveTakenEffect`) fails safe: anything it
cannot positively identify as declined counts as possibly performed.

The same rule covers an activation dying between sending the call and recording the reply. The claim
is not released for another attempt: after `APPLY_CLAIM_TIMEOUT_MS` the action is closed the same
way, saying it may or may not have taken effect.

So the cost of a network blip is a call someone has to stage again, deliberately. That is the trade
this module makes everywhere: an approval is never spent twice without a person saying so.

A failed call can always be discarded. The Workshop keeps a failed approval pending until the user
retries or discards it, and a call the agent awaits blocks its chat until then, so `reject` accepts a
`failed` record instead of refusing it. Discarding keeps the failure on record for the Gadget to
collect, so an unknown outcome is still reported as unknown, and rules out any further attempt.

## Limits

Fixed rather than configurable.

| Limit | Value | Where | Why |
| --- | --- | --- | --- |
| Described or individually granted tools per server | 200 | `tools.ts` | Bounds the picker and generated `.d.ts`; a server-wide grant can discover additional tools later |
| Catalog size | 96 KiB UTF-8 | `client.ts` | Leaves room below Durable Object's 128 KiB per-value limit for the cache wrapper and serialization overhead |
| Filtered discovery scan | 5,000 tools / 4 MiB | `client.ts` | Bounds work spent skipping unrelated tools while searching a large endpoint |
| Search query / results | 200 chars / 20 tools | `tool-search.ts` | Bounds agent-supplied matching work and the summaries returned to it |
| Hydrated definitions per facet | 200 tools / 1 MiB | `catalog.ts` | Bounds definitions fetched individually beyond the described catalog |
| Tool description | 4 KB | `client.ts` | As above, per tool, before it reaches storage |
| Tool input schema | 20 KB | `client.ts` | Dropped rather than clipped; half a schema is not a schema |
| `tools/list` pages | 50 | `client.ts` | Stops a cursor that never ends; exhaustion truncates catalogs and fails exact/search discovery as a scan limit |
| Response body | 2 MiB | `fetch.ts` | Every response is buffered whole before it can be parsed, and a `tools/call` result is otherwise unbounded |
| Bounded outbound operation | 30 seconds | `fetch.ts` | OAuth and discovery callers opt into one deadline covering redirects, pagination, body streaming, and session retry |
| Retained result | 128 KB | `action-store.ts` | Held until the Gadget collects it; oversized ones are replaced by a note |
| Retained actions | 100 | `action-store.ts` | Records are for collecting a result, not an audit log |
| Actions awaiting a decision | 50 | `action-store.ts` | These cannot be pruned, so uncapped they are an unbounded write |
| Tool description in a prompt | 600 chars | `tools.ts` | Server-controlled text in a security decision |
| Tool arguments in a prompt | 4000 chars | `tools.ts` | Agent-controlled text in the same decision |
| Server name | 60 chars | `account.ts` | As above; also stripped of Markdown |
| Redirect hops | 3 | `fetch.ts` | Each one re-checked; more is a loop, not a deployment |
| Connect link | 10 min | `connect-nonce.ts` | Single-use, and consumed on success |
| Unfinished connect | 1 hour | `connect-nonce.ts` | After which a half-built account deletes itself |

## Build & test

```
pnpm --filter @gadgets/mcp-shared build   # tsc
pnpm --filter @gadgets/mcp-shared test:run    # vitest
```
