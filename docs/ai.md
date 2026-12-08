# AI bindings and Babbit

This page lists every Workers AI binding in this repository, every place the code calls one, and
whether that binding can move to [Babbit](https://git.forgegraf.com/gmackie/babbit).

Babbit is the Worker `babbit` in the gmacko Cloudflare account (`c07a7e704db1808e1fff91bed2b1cd49`).
A consumer binds it as a service with entrypoint `AiBinding`, and the Worker then calls it like
Cloudflare's `[ai]` binding: `run`, `gateway(id)`, `models`, `toMarkdown`, `autorag` and `aiSearch`.
`@cf/` models still run on Workers AI, through Babbit. Other models go to CLIProxyAPI. Logs,
per-caller usage and gateway settings are at <https://babbit.gmac.io>.

**Status, 2026-12-08: no Worker here uses Babbit yet.** Every deployed `[ai]` binding in this
repository relies on something Babbit's `AiBinding` does not implement (see
[Blockers](#blockers)). Until those are resolved, `AI` and `WORKERS_AI` are still Cloudflare's own
`[ai]` binding, and their calls show in the Cloudflare AI Gateway dashboard, not on babbit.gmac.io.

## Where the bindings are declared

| Worker | Binding | Declared in | Deployed as |
| --- | --- | --- | --- |
| `gatekeeper-websearch` | `AI` | `packages/gatekeeper-websearch/cloudflare.config.ts` (`bindings.ai()`) | `gatekeeper-websearch` (production), `educateos-launchtrial-gatekeeper-websearch` (launch trial) |
| `gatekeeper-google` | `AI` | `packages/gatekeeper-google/cloudflare.config.ts` | `gatekeeper-google` (production) |
| `gatekeeper-microsoft` | `AI` | `packages/gatekeeper-microsoft/cloudflare.config.ts` | Not deployed in the gmacko account. Ships only in releases. |
| `workshop-backend` | `WORKERS_AI` | Not in its `cloudflare.config.ts`, which refuses one. It is injected by `scripts/production/production-config.ts:586`, `scripts/release/manifest-lib.ts:935`, `scripts/preview/staging-config.ts:377` and `scripts/run-dev-server.ts:669` (dev, only with `--use-workers-ai-binding`). | `workshop-backend` (production), `educateos-launchtrial-workshop-backend` (launch trial) |

The `wrangler.jsonc` and `wrangler.production.jsonc` files are generated. Change the
`cloudflare.config.ts` or the generator, then run `pnpm configs:generate` and
`pnpm production:configs`.

## Call sites

| File:line | Worker | Method | Model | Streams | Gateway |
| --- | --- | --- | --- | --- | --- |
| `packages/gatekeeper-websearch/src/search.ts:45` | gatekeeper-websearch | `env.AI.websearch({ gatewayId, query, provider: "ceramic", limit: 10 })` | none (web search provider `ceramic`) | no | `CF_AI_GATEWAY`, else `default`. Production sets `default`. |
| `packages/gatekeeper-google/src/workers-ai-markdown.ts:76` | gatekeeper-google | `ai.fetch("https://workers-binding.ai/to-everything/markdown/transformer")`, the binding's undocumented HTTP form of `toMarkdown`, used so the PDF streams in and the Markdown streams out | Workers AI conversion, no model named | yes, both directions | `{ gateway: { id: CF_AI_GATEWAY } }` when set. Production does not set it, so no gateway. |
| `packages/gatekeeper-google/src/google.ts:3707` | gatekeeper-google | Casts `this.env.AI` to `AiFetcher` and passes it to `pdfToText` (`drive-pdf.ts:43`), which calls the line above | | | |
| `packages/gatekeeper-microsoft/src/sharepoint-content.ts:174` | gatekeeper-microsoft | `ai.toMarkdown([{ name, blob }])` | Workers AI conversion | no | none |
| `packages/gatekeeper-microsoft/src/outlook-gatekeeper.ts:112`, `sharepoint-gatekeeper.ts:157` | gatekeeper-microsoft | Hand `this.env.AI` to the session as `host.ai`, used by the line above through `outlook-session.ts:843` and `sharepoint-session.ts` | | | |
| `packages/workshop-backend/src/ai-models.ts:947` (`bindingFetch`), used at `:1009` | workshop-backend | `WORKERS_AI.fetch(...)` against `https://workers-binding.ai/ai-gateway/gateways/<gateway>/<provider path>`. This is how every model call goes when AI Gateway mode is on and the binding transport is chosen (`ai-gateway.ts:135`). Production sets `CF_AI_GATEWAY=default` and does not set `CF_AI_GATEWAY_USE_BINDING=false`, so all agent inference goes this way. | Every `cloudflare` model in the catalog (`packages/workshop-shared/src/api.ts`, for example `@cf/zai-org/glm-5.3`, `@cf/moonshotai/kimi-k2.7-code`). The quick model is `CF_AI_GATEWAY_QUICK_MODEL` (production: `@cf/deepseek-ai/deepseek-v4.1-flash-1017`), else `@cf/meta/llama-3.3-70b-instruct-fp8-fast` (`ai-gateway.ts:15`). | yes (SSE, through pi-ai) | `CF_AI_GATEWAY` (`default` in production), with `cf-aig-metadata` from `buildMetadata` |
| `packages/workshop-backend/src/ai-gateway.ts:463` | workshop-backend | `env.WORKERS_AI.gateway(gateway).getLog(logId)` to read a call's cost | | no | same gateway |
| `packages/workshop-backend/src/web-fetch.ts:286` | workshop-backend | `env.ai.toMarkdown({ name, blob }, { gateway, conversionOptions })` for the agent's `webFetch` tool. `env.ai` is `this.env.WORKERS_AI`, set at `overseer.ts:6410`. | Workers AI conversion | no | `buildGatewayOptions(env.gateway)` |

## Durable Objects that use it

- `gatekeeper-websearch`: `WebSearchGatekeeper` hosts the session (`WebSearchSessionImpl`,
  `worker.ts:36`) that calls `search()`.
- `gatekeeper-google`: `GoogleDriveGatekeeperImpl` (`google.ts:3575`) reads Drive PDFs in
  `startSession`.
- `gatekeeper-microsoft`: `OutlookGatekeeper` and `SharePointGatekeeper` pass `env.AI` to their
  sessions.
- `workshop-backend`: `OverseerDurableObject` (`overseer.ts:11356`, through `OverseerImpl`) runs the
  agent loop, so its model calls, `webFetch` conversions and cost-log reads all use `WORKERS_AI`.
  `AdminSettings` reads the gateway config (`admin-settings.ts:699`) to list models.

## Caller names

When a Worker moves to Babbit, its `props.caller` is its deployed Worker name, so each row on
babbit.gmac.io names one Worker:

| Worker | Production caller | Launch-trial caller |
| --- | --- | --- |
| gatekeeper-websearch | `gatekeeper-websearch` | `educateos-launchtrial-gatekeeper-websearch` |
| gatekeeper-google | `gatekeeper-google` | not deployed |
| workshop-backend | `workshop-backend` | `educateos-launchtrial-workshop-backend` |
| gatekeeper-microsoft | not deployed | not deployed |

The binding would be, in the generated Wrangler config:

```jsonc
"services": [{ "binding": "AI", "service": "babbit", "entrypoint": "AiBinding", "props": { "caller": "gatekeeper-websearch" } }]
```

For workshop-backend the binding name stays `WORKERS_AI`. The code types both names as
Cloudflare's `Ai` (`worker-configuration.d.ts`, `workshop-backend/src/env.d.ts:30`), and that type
should stay. Wrangler 4.165.0, the version this repository pins, accepts `props` on service bindings.

## Blockers

1. **`websearch()`**. Babbit's `AiBinding` has no `websearch` method. gatekeeper-websearch's only
   job is that call (`search.ts:45`), so binding Babbit would break every web search.
2. **The binding's `fetch()`**. Babbit's `AiBinding` is an RPC entrypoint with no `fetch` handler.
   gatekeeper-google's PDF reading and all of workshop-backend's gateway inference call
   `fetch()` on the binding with `workers-binding.ai` URLs. On Babbit those calls would throw.
   Moving them needs either a `fetch` on `AiBinding` that serves the `workers-binding.ai` paths
   (`/ai-gateway/gateways/<id>/...` and `/to-everything/markdown/transformer`), or code here that
   calls `run`/`gateway(id).run`/`toMarkdown` instead.
3. **The release manifest.** `scripts/release/manifest-lib.ts` builds what `launch-educate-os`
   installs in any Cloudflare account. It turns a service binding's target into
   `$WORKER_NAME(<package>)` (`:895`), which only names packages in this repository, and it drops
   `props`. A district's account has no Babbit Worker. So a Babbit binding cannot go in a Worker's
   `cloudflare.config.ts` without breaking releases, and the launch-trial Workers, which were
   installed from signed release `r000002-f690372`, can only change through a new release. Babbit
   would have to be wired in by `scripts/production/production-config.ts` for the gmacko instance
   alone.
4. **gatekeeper-microsoft** only calls `toMarkdown`, which Babbit supports. It is not deployed in
   the gmacko account, and its binding reaches customers only through the release manifest (3), so
   there is nothing to move yet.

## Adding an AI call

1. Use the binding the Worker already has: `env.AI` in a gatekeeper, `env.WORKERS_AI` in
   workshop-backend. Model calls in workshop-backend go through `getModel()` (`ai-models.ts:826`)
   so they pick up the gateway, metadata, the AI call guard and cost logging. Do not call
   `WORKERS_AI.run` directly there.
2. Prefer the typed methods of `Ai` (`run`, `gateway(id).run`, `toMarkdown`) over `fetch()` on the
   binding or `websearch()`. Babbit supports the typed methods, so a new call that uses them will
   not add to the blockers above.
3. Pass a gateway (`{ gateway: { id } }`, from `CF_AI_GATEWAY`) so the call is logged and counted
   against the gateway's spend limit. Follow [AI Gateway conventions](ai-gateway-conventions.md) for
   metadata. Do not turn on body logging.
4. A Worker that gains a binding declares it in its `cloudflare.config.ts` with `bindings.ai()`
   (not workshop-backend, see the table above), then run `pnpm configs:generate`,
   `pnpm production:configs` if the Worker is in the production instance, and `pnpm lint`.
5. Add a row to the call-site table on this page.
