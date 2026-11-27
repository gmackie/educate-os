# PlayTrek gatekeeper

Connects [PlayTrek](https://playtrek.ai)'s MCP server as a Gadgets capability (#491), on each
person's own PlayTrek account. Runs as its own Cloudflare Worker and is auto-discovered by the
backend from its `GATEKEEPER_PLAYTREK` binding; its vendor ID is `playtrek`.

It is a thin connector over [`@gadgets/mcp-shared`](../mcp-shared/README.md), like the
[portal connector](../gatekeeper-mcp-portal/README.md): the endpoint is deployment configuration,
never user input. That is what lets a district grant it to teachers (`teacherConnectors`) without
granting "any MCP server", which the generic [`gatekeeper-mcp`](../gatekeeper-mcp/README.md)
(resource pattern `https://*`) would.

## Configuration

| Variable | Meaning |
| --- | --- |
| `PLAYTREK_MCP_URL` | PlayTrek's MCP endpoint, `https://playtrek.ai/mcp`. Unset or unusable (not `https`, or carrying URL credentials) hides the connector. |
| `MCP_ALLOW_INSECURE` | `"true"` permits `http://` and private hosts. Local development only; pinned `"false"` in `cloudflare.config.ts`. |
| `MCP_PDP_*`, `MCP_PDP` | Optional outbound policy check, as for the other MCP connectors. |

schoolos.gmac.io sets `PLAYTREK_MCP_URL` in `scripts/production/schoolos-gmac-io.ts`; a release
install asks for it (`deploy-inputs.json`). There is no OAuth client to configure: PlayTrek
supports dynamic client registration, so the connector registers itself during the first connect,
and PlayTrek's protected-resource metadata decides the scopes it asks for.

## The boundary

- **One resource type, exactly the endpoint.** `getSupportedResources()` returns the configured
  endpoint as its `urlPattern` (`https://playtrek.ai/mcp`), not an origin or `https://*`.
- **Any other URL is refused** in `getGatekeeperClassFor`, before anything is contacted: another
  host, another path on the same host (`/mcp-v2`, `/mcp/`), a query, another port, `http`, a
  relative URL, or a `#server=` gateway scope. `#tool=` scopes of the endpoint are accepted and
  checked against PlayTrek's catalog. See `__tests__/`.
- **No connect form.** The connect link goes straight to PlayTrek's sign-in; the account records
  the endpoint with `provenance: "deployment"`, so the server cannot rename itself over "PlayTrek".
  If the deployment changes `PLAYTREK_MCP_URL`, existing bindings fail closed and ask for a
  reconnect, which moves the account and drops every credential minted for the old endpoint.

## Approvals and sharing

Tools PlayTrek annotates `readOnlyHint: true` run straight away and are recorded as observations;
every other tool is queued for approval. The trust tier is `byo`, so no write auto-applies on
PlayTrek's annotations; every queued action is `autoApprovable: false`.

Observer contract (new-gatekeeper rules in the `write-gatekeeper` skill): every read reports
`server/playtrek`; `verifyObserverAccess()` admits only observers whose verifier stands for the
account the binding reads with, and refuses any other ID; `getHistoricalSubresources()` returns
`[]`; `addObserver()` and `removeObserver()` are no-ops. PlayTrek data is per account (a teacher's
classes, their students' transcripts), so another PlayTrek account, even the same person's, is
not admitted.

## Layout

| File | Purpose |
| --- | --- |
| `src/playtrek.ts` | Vendor, account DO, user, verifier, gatekeeper facet, session, configurator RPC |
| `src/config.ts` | Reading `PLAYTREK_MCP_URL` and refusing any other resource URL |
| `src/configurator/` | The grant UI (all tools or chosen tools; compiled into `src/generated/`) |

### District-delegated PlayTrek accounts

Set `EDUCATEOS_MCP_ISSUER` to the district's exact HTTPS origin and `PLAYTREK_MCP_URL` to its registered PlayTrek resource. The district's built-in authorization server must allow that resource and the teacher's active IF-06 delegation must permit play reads. Connect or reconnect the account and sign in to the district to consent to `mcp:tools play:read`. The account keeps its own DPoP key. It exchanges the signed-in person's district grant at `/oauth/token` for the pinned PlayTrek resource before each protected request. The ordinary PlayTrek OAuth flow is used when the district issuer setting is absent.
