# MCP shared

The shared implementation behind the MCP gatekeepers — `gatekeeper-mcp` (endpoints a user
pastes), `gatekeeper-mcp-portal` (one admin-configured portal) and `gatekeeper-playtrek` (PlayTrek's
one configured endpoint). Not a Worker; a library they
import, holding the MCP client, the OAuth chain, the account DO base, the resource-URL scope grammar,
and the queued-action store. See `README.md` and each connector's README.

- The trust boundary is `tools.ts`, and nothing outside it reads a tool's annotations: a tool the
  server declares `readOnlyHint: true` runs as an observation, everything else is queued for
  approval, and auto-*applying* a write additionally requires a `vetted` endpoint — which only the
  portal can produce, via `MCP_PORTAL_TRUST_ANNOTATIONS`.
- `pdp.ts` is the only thing that may narrow that further: an optional, administrator-configured
  Gatekeeper PDP (`MCP_PDP_*` vars) asked before a call runs and again before an approved call is
  sent. It may refuse a call or force it into the queue with `autoApprovable: false`, never widen,
  and every unclear answer refuses. Absent config must stay exactly today's behaviour; never send
  or log tool arguments. The Workshop's user assertion (`ApprovalQueue.getUserAssertion()`, or
  `applyAction`'s third argument) only names the user beside the PEP credential, in the
  `workshop-user-assertion` header; never log it, never fetch it without a configured policy, and
  refuse the call if the Workshop fails to give one.
- OAuth uses the official `@modelcontextprotocol/client`; always give SDK OAuth operations
  `sdkFetch(...)` so every request and redirect retains endpoint and SSRF checks.
