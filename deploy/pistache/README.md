# Pistache Auto (experimental)

The Bob execution host `labnuc` serves the School OS inference adapter on its tailnet.
The adapter accepts OpenAI Responses requests for `pistache-auto` and streams them to the
local Pistache gateway. School OS stores the adapter credential in the model's secret field.
Pistache keeps its operator credential on the host.

## Add the model to a Workshop account

Use a direct-mode School OS instance whose backend can reach the tailnet. From the repository
root, run the following with the usual cf-os authentication. The registration script retrieves
the inference credential over SSH and passes it to the CLI on stdin.

```sh
deploy/pistache/register.sh --url http://localhost:8787 --username YOUR_USER
```

Choose **Pistache Auto (experimental)** in a new chat. To remove the model from that account,
run `pnpm cf-os api --username YOUR_USER delete-model pistache-auto` against the same instance.
Northfield's production Workshop uses the same relay through the private `PISTACHE` service
binding to `schoolos-pistache-private`. That Worker owns the VPC service binding. Deploy it
with `pnpm exec wrangler deploy -c deploy/pistache/wrangler.jsonc` using a credential
with access to the VPC service before deploying the backend. Its backend receives the relay credential as `PISTACHE_API_KEY` from the
`educate-os` production stage. The model appears after the deployment has both the binding and
credential. Personal demo workspaces fund it through the existing conservative rate book.
The regular AI call guard applies to each request. Choose another model when billing a
connected personal Cloudflare account.

## Host configuration

Install `relay.py` in `/opt/schoolos-pistache/` and the systemd unit in
`/etc/systemd/system/`. Use a root-readable `/etc/pistache/schoolos.env` with a random
`SCHOOLOS_PISTACHE_KEY`. The unit uses the installed Pistache Python environment and
the gateway's runtime environment file. After starting the unit, route tailnet HTTPS with
`tailscale serve --bg --https=18891 http://127.0.0.1:18891`.

A Pistache 503 for “No eligible route” means it rejected the request before dispatch.
Check its account-capacity diagnostics and the downstream proxy's verified account prefixes.
