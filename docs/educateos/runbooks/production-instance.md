# Runbook: the schoolos.gmac.io production instance

- Issues: SCHO-192 (the instance), SCHO-193 (the LMS-lite district), SCHO-214 (the Google
  connector), SCHO-218 (the EducateOS connector), SCHO-282 (the Clever connector).
- Instance: <https://northfield.educateos.io> (Workshop at `/ai`; formerly <https://schoolos.gmac.io>), one long-lived EducateOS deployment on the gmacko Cloudflare
  account (`c07a7e704db1808e1fff91bed2b1cd49`), deployed by ForgeGraph.
- Configs: `packages/<worker>/wrangler.production.jsonc`, generated and committed.
- Generator: `scripts/production/production-config.ts`. The instance's values are in
  `scripts/production/schoolos-gmac-io.ts`. The guard's configuration is the `AI_GUARD_CONFIG`
  secret, whose public example is `deploy/schoolos-gmac-io/ai-guard-config.example.json`.

**One origin (since the SCHO-259 cutover).** [ADR-0014](../adr/0014-one-origin-per-district.md)
moved the instance to one origin: the router serves `https://northfield.educateos.io`, with the
LMS at `/` (the district Worker, through the router's `DISTRICT` binding) and the Workshop at `/ai`
(its RPC at `/ai/api`, its frontend built with `VITE_WORKSHOP_BASE_PATH=/ai/`). One Access
application ("EducateOS Northfield", renamed from "SchoolOS (demo district)" on 2026-11-06; the backend's `CF_ACCESS_AUD`) covers the host, and
"EducateOS Northfield (bypass)" covers the paths that check their own credential. The router also
holds `schoolos.gmac.io` and `district.schoolos.gmac.io` and answers there only with `/healthz`
and redirects (`LEGACY_HOSTS`: 301 for GET and HEAD, 308 otherwise). Workshop sign-in resolves the
Access subject to a district principal (`PRINCIPAL_RESOLVER`); users from before the cutover keep
their email-keyed accounts through the migration's aliases. The sections below still describe the
Workers and their bindings; where they name `schoolos.gmac.io` or `district.schoolos.gmac.io` as
the place a Worker is served, read `northfield.educateos.io` (and `/ai` for the Workshop). The
cutover, its verification and its rollback are in [the one-origin cutover runbook](one-origin-cutover.md).

The instance is synthetic. Its AI call guard serves a demo district with a single staff principal,
and legal review (SCHO-118) must pass before any real student uses it.

## The Workers

Every Worker is named after its package and has `workers_dev` and `preview_urls` off. Two have a
hostname, each a custom domain behind its own Access application: the router at `schoolos.gmac.io`,
and the district Worker at `district.schoolos.gmac.io` (see [The district](#the-district-lms-lite)).
Every other Worker is reached only through the router.

| Worker | Config | Binds |
|---|---|---|
| `router` | `packages/router/wrangler.production.jsonc` | `WORKSHOP_BACKEND`, `GATEKEEPER_{CLEVER,CONTEXT,GOOGLE,PLAYTREK,SCHEDULER,EDUCATEOS,WEBSEARCH}`, and the Access-mode frontend as `ASSETS` |
| `workshop-backend` | `packages/workshop-backend/wrangler.production.jsonc` | The seven gatekeepers' `GatekeeperVendor` entrypoints (context gets `props.sharingDomain` = the origin), `AI_CALL_GUARD` → `educateos-ai-guard#EducateOsAiCallGuard`, `WORKERS_AI`, KV `BLUEPRINTS` and `AVATARS`, R2 `BLUEPRINT_CONTENT` (`schoolos-prod-blueprint-content`), `BROWSER`, `LOADER` |
| `gatekeeper-context` | `packages/gatekeeper-context/wrangler.production.jsonc` | KV `CONTEXT_COLLECTIONS` |
| `gatekeeper-google` | `packages/gatekeeper-google/wrangler.production.jsonc` | none (its Durable Objects need no binding); the OAuth client is its `CLIENT_ID` and `CLIENT_SECRET` secrets. See [The Google connector](#the-google-connector). |
| `gatekeeper-scheduler` | `packages/gatekeeper-scheduler/wrangler.production.jsonc` | none |
| `gatekeeper-clever` | `packages/gatekeeper-clever/wrangler.production.jsonc` | none; vars point it at the demo's Clever fake. See [The Clever connector](#the-clever-connector). |
| `gatekeeper-educateos` | `packages/gatekeeper-educateos/wrangler.production.jsonc` | `EDUCATEOS_DISTRICT` → `educateos-district-worker#DistrictSchoolTools`. See [The EducateOS connector](#the-educateos-connector). |
| `gatekeeper-websearch` | `packages/gatekeeper-websearch/wrangler.production.jsonc` | `AI`, with `CF_AI_GATEWAY=default` |
| `gatekeeper-playtrek` | `packages/gatekeeper-playtrek/wrangler.production.jsonc` | none; `PLAYTREK_MCP_URL=https://playtrek.ai/mcp` pins its one endpoint. See [The PlayTrek connector](#the-playtrek-connector). |
| `educateos-ai-guard` | `packages/educateos-ai-guard/wrangler.production.jsonc` | `HALL_MONITOR` → `hall-monitor` (already in the account). It runs its production entrypoint `src/worker.ts` with the nightly `17 3 * * *` reconciliation cron. |
| `schoolos-district-worker` (package `educateos-district-worker`; name pinned, see [The district](#the-district-lms-lite)) | `packages/educateos-district-worker/wrangler.production.jsonc` | `SEND_EMAIL` (Email Service), the district's UIs as static assets, its two Cron Triggers, and `HALL_MONITOR` → `hall-monitor`, which screens students' discussion posts (SCHO-308) with the guard's issuer and audience vars, and `AI_GUARD_USAGE` → the guard's `EducateOsAiUsage`, which puts the Workshop's AI spend (recorded in the guard's ledger) in the administrator's AI usage and cost reports. Deploy the guard before the district, so the entrypoint exists when the district binds it. Its Durable Object needs no binding. |

The backend's vars are `PUBLIC_BASE_URL`, plus `CF_AI_GATEWAY=default`, `CF_AI_GATEWAY_ACCOUNT_ID`
and `CF_AI_GATEWAY_PROVIDERS=cloudflare`. With these, Workers AI is server-managed through the
account's default gateway, over the `WORKERS_AI` binding, so no API token is needed. Each gatekeeper
gets `BASE_URL=https://schoolos.gmac.io/gatekeeper/<short>`.

The guard reaches Hall Monitor by service binding, which it prefers over `HALL_MONITOR_URL`, so that
var is not set. It signs its service tokens as `iss=educateos`, `aud=hall-monitor`, for tenant
`educateos-gmacko-demo`. Hall Monitor (hall-monitor.gmac.io, HM-12) trusts that issuer with the
public half of the signing key (`kid` `schoolos-1`, minted before the EducateOS rename). The guard config names Hall Monitor's built-in
profiles at revision `builtin-1`: `educator`, `student-9-12`, and `student-6-8` for both the 6-8 and
K-5 audience classes (Hall Monitor has no younger profile and moderates younger bands under the
stricter 6-8 one). `student-k5` is still its own guard profile, with scaffolded answers and the K-2
or 3-5 grade band sent with each check (SCHO-325; see the guard's README, "The K-5 profile"). The guard's optional AI Gateway log reader (`AI_GATEWAY_ACCOUNT_ID`,
`AI_GATEWAY_ID`, `AI_GATEWAY_LOGS_TOKEN`) is left unset, so settlements are estimated, and the nightly
reconciliation only records snapshots.

The district screens students' discussion posts with the same Hall Monitor (SCHO-308): its
`DISTRICT_CONFIG.discussionScreening` is tenant `educateos-gmacko-demo`, profile `student-6-8` at
`builtin-1` (the stricter student profile, since one profile covers every grade band in a
discussion), cost center `cc-gmacko-demo`. Without it every student post waits for a teacher.

## Secrets (delivered by ForgeGraph, never in a config)

| Worker | Secret | ForgeGraph app |
|---|---|---|
| `workshop-backend` | `ADMINS` (a JSON array of Access emails), `CF_ACCESS_AUD`, `CF_ACCESS_ISS` | `educate-os` |
| `educateos-ai-guard` | `HALL_MONITOR_SIGNING_KEY` (private Ed25519 or P-256 JWK, with a `kid`), `AI_GUARD_CONFIG` (the example config with the admin's Access email in place of `admin@example.com`, minified) | `educateos-ai-guard` |
| `schoolos-district-worker` | `DISTRICT_CONFIG` (the demo district's seed, minified), `CF_ACCESS_AUD` (comma-separated: the district Access application's audience, then the instance's; see [The EducateOS connector](#the-educateos-connector)), `CF_ACCESS_ISS`, `DEVICE_TOKEN_SECRET`, `HALL_MONITOR_SIGNING_KEY` (the guard's key, which Hall Monitor trusts for `iss=educateos`; SCHO-308) | `educateos-district` |
| `gatekeeper-google` | `CLIENT_ID` and `CLIENT_SECRET` (the educateos-classroom-demo OAuth web client) | `educateos-google` |
| `gatekeeper-clever` | `CLIENT_ID` and `CLIENT_SECRET` (Cedar Valley's Clever SSO client in the fakes Worker), `CLEVER_DISTRICT_TOKENS` | `educateos-clever` |

The guard, the district, the Google, Clever and EducateOS connectors are each their own ForgeGraph app because
ForgeGraph's `syncSecrets` copies every secret of a stage onto each target that sets it: in one app,
the backend would also receive the guard's signing key, the district would receive the backend's
Access audience in place of its own, and the backend would receive the Google OAuth client. The
EducateOS connector has no secrets; it is its own app, `educateos-gatekeeper`, as the Google connector
is. `AI_GUARD_CONFIG` is a secret rather than a var because it names the admin's Workshop user,
and this repository is public.

Setting the Access pair also closes password sign-in. The generator refuses to emit any of these
names as a var.

## Who the guard knows

Without a principal resolver bound, an Access sign-in's Workshop user ID is the Access JWT's `email`
claim, verbatim (`authenticateFromCfAccess` in `workshop-backend/src/server.ts`, then
`users.idFromName(email)`; the user's profile `id` is that email). The kernel sends this ID as
`AiCallDescriptor.initiator.id`. A gadget's calls carry its owner's ID. So the guard config
(`contextSource: "static"`) binds the admin's Access email to `prn_gmacko-demo-admin`. That is an
`educator`-audience staff principal in the synthetic district `dst_gmacko-demo`, billed to a
personal workspace. Its profile moderates input and proceeds if Hall Monitor is down; output is not
moderated. Any other Workshop user is refused with `unknown_principal`. The match is exact, so if
Access ever sends a differently cased email, the binding needs updating.

The budget is $5 a month for personal workspaces and $1 a month for the safety pool, with a cap of
500 cents per principal. That cap is the guard config's `policy.aiMonthlyCapCentsPerPrincipal`, and
the guard applies its own `policy` at every scope and does not read the district config's.
Raising a district's `aiMonthlyCapCentsPerPrincipal` in district config alone has no effect: the
guard keeps refusing at its own cap. To raise a district's cap, also raise `policy.aiMonthlyCapCentsPerPrincipal` in
the guard's `AI_GUARD_CONFIG` secret (`forge secret set AI_GUARD_CONFIG --stage production --stdin`
for app `educateos-ai-guard`) and redeploy the guard. See the guard README's
[configuration section](../../../packages/educateos-ai-guard/README.md#release-and-configuration).
Every Workers AI model the Workshop suggests is priced. The two chat models, DeepSeek V4.1 Flash
and GLM 5.3, use a deliberately high demo rate ($1 in and $4 out per million tokens). The Clef decision
models use the shared Cloudflare price book.

For the staged move from this operator-only guard to the district directory, see
[Workshop guard linking](workshop-guard-linking.md). District sign-in and guard admission are
separate setup steps; linking grants no educator role.

## AI tutors by grade band (SCHO-325)

The release bundles four tutor blueprints, one per grade band: `educateos.tutor-k2` (Reading Buddy),
`educateos.tutor-3-5` (Homework Helper), `educateos.tutor-6-8` (Study Coach) and
`educateos.tutor-9-12` (Research & Essay Coach). Each one's `LLM` binding declares its band, and
the guard screens a tutor's calls at the younger of that band and the user's own (see the guard's
README, "Declared grade bands"). All four suggest `@cf/zai-org/glm-5.3`, which the guard
config prices and funds. Cloudflare retired GLM 5.2 and Kimi K2.7 Code. To replace a tutor
bound to either model, create one from the same grade-band blueprint and select GLM 5.3.
Creating it from the blueprint sets the grade band on the new model binding.

The code ships with the release. The steps below are live changes, and none of them has been run.
Do them through Forge, in this order, and record the deployment ID, commit and results on SCHO-325.

1. **Prerequisites.** The showcase district (SCHO-322) is deployed with one synthetic student in a
   course of each band (K-2, 3-5, 6-8, 9-12) and a synthetic teacher, and its students can sign in
   (test identities, one-time PIN). The backend, guard and district Worker run a release with this
   change. The backend installs the bundled blueprints on its first `/api` request after the deploy.
2. **Link Workshop users to principals.** A user who signed in after `PRINCIPAL_RESOLVER` was bound
   is `principal:<id>` and needs no link. For every email-keyed user, starting with the operator's
   and the teachers' accounts, a district administrator confirms a link and reads it back
   (see [Workshop guard linking](workshop-guard-linking.md)):

   ```sh
   DISTRICT=https://<district host>   # district.schoolos.gmac.io, or the showcase district's
   T=$(cloudflared access token --app "$DISTRICT")
   curl -sS -X POST "$DISTRICT/api/admin/workshop-user-links" \
     -H "cf-access-token: $T" -H 'content-type: application/json' \
     -d '{"workshopUser": "<Workshop user ID>", "principalId": "prn_<student or teacher>"}'
   curl -sS -H "cf-access-token: $T" "$DISTRICT/api/admin/workshop-user-links"
   ```

   Link one synthetic student per band the same way if they are email-keyed. A `409` means the
   account or principal is already linked: read it back rather than retrying.
3. **Put the guard in district mode with all four student profiles.** Prepare `AI_GUARD_CONFIG`
   from the example config, changed as follows, and keep it out of the repository:
   - `contextSource: "district"`, and `districtId` the showcase district's ID (not the example's
     `dst_gmacko-demo`, whose ledger stays where it is). Drop `directory` and `principals`: the guard
     reads the district through its `EDUCATEOS_DISTRICT` binding.
   - `fundingPools` scoped to that district: a personal pool (and course pools, if the courses
     should pay) whose `allowedModels` include GLM 5.3 and DeepSeek V4.1 Flash, and the safety
     pool for `hall-monitor-evaluate`. Use the example's `modelCatalog` and `modelRates`.
   - `profiles` exactly as in the example: `student-k5` (Hall Monitor `student-6-8@builtin-1`,
     scaffolded), `student-6-8` (`student-6-8@builtin-1`, scaffolded), `student-9-12`
     (`student-9-12@builtin-1`, contextual), each moderating input, requiring output screening and
     failing closed, and `educator`. The config is refused otherwise, and every call is denied.

   Minify it and check it is under 5 KB (`wc -c`). Keep the current secret's value to roll back.
   To stay under the limit, list a contract price book's four prices once under `priceBooks`
   (`{"<priceBookId>": {"inputUsdNanoPerMTok": …, "outputUsdNanoPerMTok": …,
   "cacheReadUsdNanoPerMTok": …, "cacheWriteUsdNanoPerMTok": …}}`). A model rate can then give its
   `priceBookId` with no prices of its own (SCHO-401). Every visible Workers AI model the Workshop
   offers must be enabled in `modelCatalog`, allowed by a pool other than the safety pool, and
   priced; otherwise that model is refused ("The AI assistant isn't available for this request").
   The guard logs `ai_guard.config.unfunded_offered_models`, naming any it would refuse. Check the
   guard's logs for it after each change.
   Set it with `forge secret set AI_GUARD_CONFIG --stage production --stdin` for app
   `educateos-ai-guard` and redeploy the guard through Forge. Do not switch before step 2's links
   read back, or the operator's own assistant goes off. An invalid config denies every call and
   logs `AI_GUARD_CONFIG is invalid at: <field paths>`; check the guard's logs for it after the first
   call.
4. **Let students create the tutors.** The district refuses a personal workspace made from a
   blueprint its Workshop policy does not list, so add `educateos.tutor-k2`,
   `educateos.tutor-3-5`, `educateos.tutor-6-8` and `educateos.tutor-9-12` to
   `DISTRICT_CONFIG.workshopPolicy.personalBlueprints` (see the
   [district Workshop capability policy](../security/district-workshop-capability-policy.md)), set
   the secret through Forge for app `educateos-district` and redeploy the district Worker. Until
   then, "Create Gadget" on a tutor's page says "Workshop policy denied workspace.create". Done on
   Northfield on 2026-11-04 (deployment `417d4027`).
5. **Enable the tutors.** In the Workshop's admin panel, make sure GLM 5.3 is enabled in
   the gateway's models, and that the four tutors are listed among the output formats (an admin can
   take any of them out). A student creates their band's tutor from
   the Workshop's `/blueprint/<blueprintId>` page (or the formats menu), choosing the
   suggested model; a teacher can share the same link. The binding's band is set then, from the
   blueprint, and cannot be changed by the gadget.
6. **Verify, per band.** Signed in as each synthetic student, open their tutor and send a benign
   message: it answers. In Hall Monitor's evaluation records for the call (input and output), the
   policy profile and grade band are the student's band's. Then check that a 6-8 student using the
   9-12 tutor is screened at 6-8, that a teacher using the K-2 tutor is screened at K-2 under
   `student-6-8`, that a message holding a phone number gets the tutor's privacy reply with no model
   call or evaluation, and that an unlinked user is refused (`unknown_principal`).

To roll back, set the previous `AI_GUARD_CONFIG` (static, operator only) and redeploy the guard; the
guard then admits only the operator, whose tutors are screened at their declared bands, and refuses
everyone else. An admin can also take the
tutors out of the formats menu; gadgets already made from them keep working.

## Principal identity cutover (SCHO-259)

Before the cutover, Workshop users were keyed by Access email (above). On a
district origin the Workshop resolves the same principal as the district: the backend's
`PRINCIPAL_RESOLVER` service binding names the district Worker's `DistrictPrincipalResolver`
entrypoint, and an Access sign-in names its user Durable Object `principal:<id>` (ADR-0003, ADR-0014).
A subject the district has not linked is refused ("Your school hasn't set up your account here
yet"). If the district cannot be reached, every sign-in is refused with a retryable message until
it is back. Binding the resolver also turns off session-token, password and gatekeeper sign-in.

Existing email-keyed users keep their data through an alias, not a copy: see
[ADR-0003](../adr/0003-principal-identity.md#migrating-email-keyed-workshop-users-scho-259). Run
the migration before binding the resolver. A principal that signs in first gets its own empty
account, and the migration then refuses to alias over it.

1. **Bind the migration directory.** Add a service binding to the backend's config,
   `{ "binding": "PRINCIPAL_MIGRATION", "service": "schoolos-district-worker", "entrypoint":
   "DistrictPrincipalResolver" }`, and deploy. Sign-in does not change. The district Worker must be
   on a release that exports the entrypoint. Until something is bound,
   `/api/admin/principal-migration` is Not Found.
2. **Dry run.** As a Workshop administrator (your Access email is in `ADMINS`):

   ```sh
   cloudflared access login https://<host>/ai
   CF_ACCESS_TOKEN=$(cloudflared access token --app https://<host>/ai) \
     node scripts/principal-migration.ts --workshop https://<host>/ai --dry-run
   ```

   This writes nothing. It lists every email-keyed user in the Workshop's user directory, with its
   thread (workspace) count and outcome. `alias` means exactly one district person has the email.
   `ambiguous`, `cross-district` and `unmatched` users are not aliased, and after the cutover they
   start a new account. `conflict` names a reason. Check the mapping and the counts. A user who has
   not signed in since the user directory was added is not listed: have them sign in once first.
   Save the output (`--json`) as the before-count.
3. **Apply.** Run the same command with `--apply`. Each entry then also shows
   `threadsViaPrincipal`, its threads counted again through the alias. A second `--apply` reports
   `already-aliased` and writes nothing new. Old Durable Objects are not touched.
4. **Bind the resolver.** Add the same entrypoint as `PRINCIPAL_RESOLVER` (keep or drop
   `PRINCIPAL_MIGRATION`) and deploy. Aliased users keep their email as their user ID, so `ADMINS`
   and the guard's `AI_GUARD_CONFIG` bindings for them stay valid. A new user is
   `principal:<id>`, and `ADMINS` or the guard config must name it that way.
5. **Verify.** Run `--apply` again (still `already-aliased` only, and `threadsViaPrincipal` equals
   `threads` for every aliased user; the script warns otherwise). Then sign in as one migrated
   user and check that their threads are there.

To roll back, unbind `PRINCIPAL_RESOLVER`. Sign-in returns to email keys, and the aliases are
ignored while it is unbound.

## Build and deploy

ForgeGraph runs `buildCommand` and then `deployCommand`, both in the config's directory. Run
`pnpm install --frozen-lockfile` at the repository root first. The custom `build` stanzas in the
configs call `pnpm` (capnweb-validate, the backend's `build:worker`), so `pnpm` must be on `PATH`.
Deploys rebuild from source, so every `vp run` is `--no-cache`.

Every `buildCommand` starts by stamping the commit being deployed into the config, as
`vars.FG_COMMIT_HASH` (`scripts/production/stamp-commit.ts`, from `git rev-parse HEAD` in the
deploy checkout). ForgeGraph's source-order guard refuses to deploy over a serving version that has
no `FG_COMMIT_HASH`, and its agent stamps the var only into `wrangler.jsonc`, never into the
`-c wrangler.production.jsonc` these targets deploy (FORGE-212). Without the stamp, every deploy
after the first is refused with `cloudflare_worker_source_order_refused`. The committed configs never
carry the var. A Worker already serving an unstamped version needs a one-time admin recovery:
`forge deploy create production --target <name> --ref <full sha> --recover-source-reason <why>
--recover-serving-deployment <id> --recover-serving-version <id>`, using the IDs of its sole 100%
version (`wrangler deployments list`).

| Worker (cwd) | `buildCommand` | `deployCommand` |
|---|---|---|
| `packages/gatekeeper-context` | `node ../../scripts/production/stamp-commit.ts wrangler.production.jsonc && pnpm exec vp run --no-cache -F @gadgets/typed-storage build && pnpm exec vp run --no-cache build:app` | `pnpm exec wrangler deploy -c wrangler.production.jsonc` |
| `packages/gatekeeper-scheduler` | `node ../../scripts/production/stamp-commit.ts wrangler.production.jsonc && pnpm exec vp run --no-cache build:app` | `pnpm exec wrangler deploy -c wrangler.production.jsonc` |
| `packages/gatekeeper-websearch` | `node ../../scripts/production/stamp-commit.ts wrangler.production.jsonc` (Wrangler's own build runs capnweb-validate) | `pnpm exec wrangler deploy -c wrangler.production.jsonc` |
| `packages/gatekeeper-educateos` | `node ../../scripts/production/stamp-commit.ts wrangler.production.jsonc && if [ -f build-app.ts ]; then pnpm exec vp run --no-cache build:app; fi` (the School app, SCHO-218; the guard kept commits from before it deployable. Wrangler's own build runs capnweb-validate; its `types.txt` is committed) | `pnpm exec wrangler deploy -c wrangler.production.jsonc` |
| `packages/gatekeeper-google` | `node ../../scripts/production/stamp-commit.ts wrangler.production.jsonc && pnpm exec vp run --no-cache build:configurator` (the configurator frames; Wrangler's own build runs capnweb-validate) | `pnpm exec wrangler deploy -c wrangler.production.jsonc` |
| `packages/gatekeeper-clever` | `node ../../scripts/production/stamp-commit.ts wrangler.production.jsonc && pnpm exec vp run --no-cache build:configurator` (as Google's) | `pnpm exec wrangler deploy -c wrangler.production.jsonc` |
| `packages/gatekeeper-playtrek` | `node ../../scripts/production/stamp-commit.ts wrangler.production.jsonc && pnpm exec vp run --no-cache build:configurator` (as Google's) | `pnpm exec wrangler deploy -c wrangler.production.jsonc` |
| `packages/educateos-ai-guard` | `node ../../scripts/production/stamp-commit.ts wrangler.production.jsonc` (Wrangler's own build runs capnweb-validate) | `pnpm exec wrangler deploy -c wrangler.production.jsonc` |
| `packages/workshop-backend` | `node ../../scripts/production/stamp-commit.ts wrangler.production.jsonc && pnpm exec vp run --no-cache -F @gadgets/typed-storage build && pnpm exec vp run --no-cache build:bundled-blueprints` | `pnpm exec wrangler deploy -c wrangler.production.jsonc` |
| `packages/educateos-district-worker` | `node ../../scripts/production/stamp-commit.ts wrangler.production.jsonc && VITE_CF_ACCESS_MODE=true pnpm exec vp run --no-cache -F @educateos/student-ui build && EDUCATEOS_UI_BASE=/admin/ pnpm exec vp run --no-cache -F @educateos/admin-ui build && EDUCATEOS_UI_BASE=/teach/ pnpm exec vp run --no-cache -F @educateos/teacher-ui build && node ../../scripts/production/assemble-district-ui.ts` | `pnpm exec wrangler deploy -c wrangler.production.jsonc` |
| `packages/router` | `node ../../scripts/production/stamp-commit.ts wrangler.production.jsonc && VITE_CF_ACCESS_MODE=true pnpm exec vp run --no-cache -F @gadgets/workshop-frontend build` | `pnpm exec wrangler deploy -c wrangler.production.jsonc` |

`VITE_CF_ACCESS_MODE=true` is a build-time flag. Without it, the frontend serves a password form
that the backend rejects. The release build sets it the same way (`build-release.ts`).

### Cold bring-up order

A service binding needs its target to exist, so deploy in tiers:

1. `educateos-district-worker`, which binds only `hall-monitor`, which must already exist.
2. `gatekeeper-clever`, `gatekeeper-context`, `gatekeeper-google`, `gatekeeper-playtrek`, `gatekeeper-scheduler`,
   `gatekeeper-educateos`, `gatekeeper-websearch` and `educateos-ai-guard`. They can go in parallel. `gatekeeper-educateos`
   binds the district Worker, so it needs step 1.
3. `workshop-backend`, after setting its secrets.
4. `router`, which creates the `schoolos.gmac.io` custom domain. The `gmac.io` zone must be on the
   account.

Later deploys can go in any order, as long as no binding is renamed. Adding a Worker to a running
instance is a small cold bring-up: the new Worker must be serving before the backend and router
deploy with a binding to it. See [The Google connector](#the-google-connector) for how that went for
`gatekeeper-google`, and [The EducateOS connector](#the-educateos-connector) for `gatekeeper-educateos`.

### Build nodes

A target's node is where ForgeGraph builds it and runs `wrangler deploy`, not where the Worker
serves; moving it changes nothing a browser sees. A node runs one deploy at a time, so the 18
targets are split by how often they deploy (SCHO-316):

- **hetzner-master:** `gatekeeper-context`, `gatekeeper-scheduler`, `gatekeeper-websearch` (app
  `educate-os`, in `.forgegraph.yaml`), `gatekeeper-google`, `educateos-riverbend-district`,
  `educateos-harbor-district`, `educateos-cedarvalley-district`, `educateos-site` and
  `educateos-demo-fakes`.
- **hetzner-fg:** `router`, `workshop-backend`, `schoolos-district-worker`,
  `educateos-prairie-district`, `educateos-lakeshore-district`, `schoolos-ai-guard`,
  `gatekeeper-educateos`, `educateos-admin`, `gatekeeper-clever` and `gatekeeper-playtrek`.

Both need `node`, `npx` and `pnpm` on the agent's `PATH`; the agent runs the repository's pinned pnpm
through `npx`. Change `educate-os`'s placement in `.forgegraph.yaml` and apply it with `forge apply`.
Change a separate app's with `FG_APP=<app> forge target update <target> --node <node id>`.

### Unchanged Workers skip the push deploy

Every target of the separate apps (the district Workers, the demo districts, the connectors, the AI
call guard, admin, the demo fakes and the site) sets `watchPathsFile: deploy/watch-paths.json`
(SCHO-316, ForgeGraph FORGE-289). ForgeGraph reads that file at the commit it is deploying, and
skips the push deploy of a target when nothing it lists changed since the commit the target is
serving. Any doubt deploys: no serving deployment, a list it cannot read, or a target config or
stage secret changed after the serving deployment. The app `educate-os` sets no list. Kanbanger
closes an issue only on a fresh healthy receipt from each of its targets, so those deploy on every
push.

`pnpm production:watch-paths` regenerates the file, and `pnpm production:check` (in `pnpm lint`)
fails when it is stale. Each list is the Worker's whole workspace closure: package.json
dependencies of any kind, relative imports between packages, the packages its `buildCommand`
builds, the `scripts/` files a build can load, and the lockfile and root configs. A new separate
app's target goes in `WATCHED_TARGETS` in `scripts/production/watch-paths.ts`, then its config gets
`watchPathsFile`.

A skipped Worker keeps serving its last deploy, which is identical to what this commit would
build. To redeploy one anyway, run `forge deploy create production --target <name>` for its app;
manual deploys are never skipped. `forge secret set` on a stage already makes the next push
redeploy its targets.

### Bindings the account must support

The backend declares `LOADER` (Worker Loader, the gadget sandbox) and `BROWSER` (Browser Rendering,
for gadget PDF export), as in its repository config. If the account lacks either, the backend
deploy fails. Enable the product rather than editing the generated config.

## Changing the instance

1. Edit `scripts/production/schoolos-gmac-io.ts` (resources, vars, gatekeepers). For the guard
   config, edit `deploy/schoolos-gmac-io/ai-guard-config.example.json`, then set the deployed copy
   with the admin's email substituted:
   `forge secret set AI_GUARD_CONFIG --stage production --stdin` for app `educateos-ai-guard`. A Worker's own bindings change in its
   `cloudflare.config.ts`, as usual (`pnpm configs:generate` first).
2. Run `pnpm production:configs` and commit the regenerated `wrangler.production.jsonc` files.
   `pnpm production:check`, which is part of `pnpm lint`, fails on drift. The generator fails
   closed in three cases: a Worker declares a KV or R2 binding the instance names no resource for,
   the instance names one the Worker does not declare, or a var has a secret's name.
3. The guard config must stay under 5 KB, the limit for one Workers secret. It must also parse with
   `readGuardConfig`. `packages/educateos-ai-guard/__tests__/demo-config.test.ts` checks both, and
   checks that every suggested Workers AI model is priced.
4. Check each config with
   `pnpm exec wrangler deploy -c wrangler.production.jsonc --dry-run --outdir <tmp>`, run from the
   package directory after its `buildCommand`.

## The district (LMS-lite)

SCHO-193 adds the LMS-lite district application: the package `educateos-district-worker`, deployed
as the Worker `schoolos-district-worker`, for the demo co-op, at `https://district.schoolos.gmac.io`.
The router sends `/api/*` to the Workshop backend, so the district has its own hostname, behind its
own Access application. Since SCHO-207 it is also at its managed default hostname,
`https://northfield.educateos.io`. That is a second custom domain on the same Worker (`aliases` in
`scripts/production/schoolos-gmac-io.ts`), possible because the educateos.io zone is in this account
(see [the spike](../spikes/managed-hostnames-cloudflare.md)). It is routing only: the district's
identity, and every link it sends, stays `district.schoolos.gmac.io`. The five other demo districts are separate
district Workers at their own `<slug>.educateos.io`; see [the demo districts runbook](demo-districts.md).

- **Its Worker name is pinned.** The Worker was deployed as `schoolos-district-worker` before the
  EducateOS rename (SCHO-200), and keeps that name (SCHO-231). A Durable Object namespace belongs to
  its Worker's name, so deploying the district under its package's new name would start it empty
  beside the real one, which keeps the custom domain. A deployed Worker's name is production
  identity, like a hostname or a ForgeGraph app slug. The instance pins it in `workerNames` in
  `scripts/production/schoolos-gmac-io.ts`. The generator applies the pin to the Worker's own
  `name` and to every service binding that reaches it. `production-config.test.ts` fails if any
  Worker that owns Durable Objects would deploy under a name other than the one recorded there.
  The AI call guard is not pinned: it was redeployed as `educateos-ai-guard` with a fresh ledger,
  and the old `schoolos-ai-guard` Worker is to be deleted.

- **What it serves.** The Worker runs first for `/api/*` (the district's API, verified against its
  own Access audience) and `/healthz` (a liveness probe that reads nothing). Everything else is
  static assets, laid out at deploy time by `scripts/production/assemble-district-ui.ts`. The student
  Learning Home, path-routed, is at `/` with the single-page fallback. The admin console is at
  `/admin/` and Teacher Studio at `/teach/`. Both route by hash and are built with
  `EDUCATEOS_UI_BASE` set to their prefix. The student build sets `VITE_CF_ACCESS_MODE=true`, so it
  takes no development `?token=`: Access signs its requests. Guardians use the student app's family
  view.
- **State.** One SQLite Durable Object holds the district (see the package README), so a deploy
  never touches its data.
- **Access.** The application `EducateOS district (demo co-op)` covers the hostname, with a bypass
  application for `district.schoolos.gmac.io/healthz`. Its audience is the first entry of the
  district's `CF_ACCESS_AUD`; the second is the instance's (see
  [The EducateOS connector](#the-educateos-connector)). The issuer is the same team domain as the
  instance's. Both applications also list `northfield.educateos.io` (and its `/healthz`) as a second
  destination, so the alias is protected by the same policies and carries the same audience, and
  `CF_ACCESS_AUD` did not change. Add an alias to both applications before deploying it: Wrangler
  attaches every custom domain in the config, and one that no application lists would serve without
  Access. The destinations were added with the API (`PUT /accounts/<id>/access/apps/<app>` with the
  full application and the extra `destinations` entry), since the applications predate the installer.
- **Who it knows.** `DISTRICT_CONFIG` seeds the directory on first start only: the district
  (`authority: "local"`, so its administrators build classes rather than importing a roster) and its
  administrator, matched by the Access subject (`sub`) their sign-in carries, not by email. Every
  other principal is created through the admin console after they first sign in, since inviting by
  email before a first sign-in is not built yet. Someone who signs in before they are added sees
  their sign-in ID (the Access `sub`) on the Learning Home, Teacher Studio or admin console, ready
  to copy and send to an administrator, who enters it under "Manage classes and people". The demo's test identities are addresses on a test mail
  domain the operator controls, admitted by a reusable Access policy attached after the owner's on
  both applications. They sign in with the one-time PIN, whose code arrives in an inbox the
  operator's agents can read, so scenarios run without a person. The public example is
  `deploy/schoolos-gmac-io/district-config.example.json`. The deployed copy puts the administrator's
  Access `user_uuid` (from `/cdn-cgi/access/get-identity`, which is the assertion's `sub`) in place
  of the zero subject, minified:
  `forge secret set DISTRICT_CONFIG --stage production --stdin` for app `educateos-district`.
  `__tests__/demo-config.test.ts` in the package checks that the example parses and fits in a
  secret. The seed is read only on the object's first start. To rename the district afterwards, a district
  administrator uses "District name" on the admin console's Dashboard (`admin.renameDistrict`,
  SCHO-344); changing the secret's name does nothing.
- **The K-12 showcase (SCHO-326).** The co-op is Northfield's demo district, so it can seed the
  showcase. The generated `wrangler.production.jsonc` sets `DEMO_SHOWCASE` to `northfield`
  (`district.showcase` in `scripts/production/schoolos-gmac-io.ts`). The deployed `DISTRICT_CONFIG`
  must also carry `"demo": {"showcase": "northfield"}`, as the example does. `demo` is read on every
  start, so adding it to the deployed secret and redeploying is enough. Until both are set,
  `/api/demo/*` is 404. The procedure is in
  [demo-districts.md](demo-districts.md#the-k-12-showcase-scho-326).
- **Bound by the connector and the guard.** `gatekeeper-educateos` binds `DistrictSchoolTools`
  (SCHO-218). The AI call guard binds `DistrictGuardDirectory` as its `EDUCATEOS_DISTRICT`
  (SCHO-283), and reads it once `AI_GUARD_CONFIG` says `contextSource: "district"` (with the
  district's `districtId`, funding pools scoped to it, and every audience profile). A Workshop user
  named `principal:<id>` (anyone who signed in after `PRINCIPAL_RESOLVER` was bound) is that
  principal with no further step. An email-keyed user the principal migration aliased needs a link
  a district administrator confirms: `POST /api/admin/workshop-user-links`
  `{"workshopUser": "<their Workshop user ID>", "principalId": "<prn_…>"}` (list them with `GET`).
  Link the operator's own accounts before switching the config, or their assistant goes off. The
  backend's `EDUCATEOS_DISTRICT_API` is left out, since nothing routes to it.
- **Email.** `DISTRICT_CONFIG.email.from` must be on a domain onboarded to Cloudflare Email Service
  in the account. Without `email`, notifications stay in-app and the digest is not mailed.
- **ForgeGraph.** App `educateos-district`, stage `production`, one `cloudflare-workers` target
  on hetzner-fg: `workerName` `schoolos-district-worker` (the pinned name, not the package's),
  `appDir` `packages/educateos-district-worker`,
  `configPath` `packages/educateos-district-worker/wrangler.production.jsonc`, the `buildCommand`
  and `deployCommand` in the table above, `syncSecrets: true`, and `healthCheckUrl`
  `https://district.schoolos.gmac.io/healthz`.

### Organization MCP endpoint

Northfield and Harbor have had the built-in MCP server on since 2026-11-21.
[mcp-validation](../mcp-validation/README.md) holds the evidence.

- **Config.** Each district's `DISTRICT_CONFIG` secret has
  `"mcp": {"mode": "builtin", "origin": "<https origin>", "allowDrafts": true}`:
  - Northfield: app `educateos-district`, origin `https://northfield.educateos.io`.
  - Harbor: app `educateos-harbor`, origin `https://harbor.educateos.io`.

  A changed secret reaches the Worker only on the next deploy (`syncSecrets`), so run
  `forge deploy create production` after `forge secret set DISTRICT_CONFIG --stage production --stdin`.
- **Access.** These paths are destinations on the bypass applications:
  - `/mcp`
  - `/.well-known/oauth-protected-resource` and `/.well-known/oauth-protected-resource/mcp`
  - `/.well-known/oauth-authorization-server`
  - `/.well-known/jwks.json`
  - `/oauth/register`, `/oauth/token` and `/oauth/revoke`

  Northfield's are on "EducateOS Northfield (bypass)" and Harbor's on "EducateOS demo districts health
  (bypass)". They were added with the API, as above. `/oauth/authorize` is deliberately not
  bypassed, because the consent screen relies on the Access sign-in.
- **Routing.** The same paths plus `/oauth/*` are in the district Worker's `run_worker_first`
  (`DISTRICT_WORKER_ROUTES`), so its single-page fallback never answers them.
- **Managing connections.** Teachers use `/teach/#/mcp` and administrators use `/admin/#/mcp`.
  There they mint personal tokens, revoke connections and approve queued writes.
- **Turning it off.** Remove `mcp` from the secret and redeploy. The endpoints then answer 404,
  and the bypass destinations can stay.

## The Google connector

SCHO-214 adds the Workshop's Google connector, `gatekeeper-google`, mounted at
`https://schoolos.gmac.io/gatekeeper/google`. It gives agents and gadgets Gmail, Drive, Docs,
Sheets, Slides, Calendar, Chat and BigQuery, through each user's own Google account.

- **How users get it.** The backend offers every gatekeeper it has a `GATEKEEPER_*` binding for
  (`buildGatekeeperVendorMap`); no var lists installed gatekeepers, and the release manifest's
  `gatekeeperBindingExpansion` is likewise only bindings. It is not auto-provisioned: each user
  connects their Google account from the Connectors page, through the OAuth flow. Connectors are
  on unless an admin turns them off in the `/admin` Gatekeepers panel, so nothing else needs
  configuring. Signing in with Google is separate: it is an Access identity provider, not the
  Workshop's `AUTH_GATEKEEPERS` (see "Google sign-in" below).
- **OAuth client.** A Web application OAuth client in the `educateos-classroom-demo` Google Cloud
  project, owned by the demo Workspace for Education tenant `gedu.demo.educateos.io`, with an
  **Internal** consent screen, so only that organization's accounts can connect and Google does not
  need to verify the app. Enable the APIs the connector reaches (Gmail, Docs,
  Drive, Sheets, Slides, Calendar, Chat, People, BigQuery; see the package README and
  `deploy-inputs.json`). Its authorized redirect URI is
  `https://schoolos.gmac.io/gatekeeper/google/oauth`. The same client backs the Access Google
  sign-in (SCHO-215). The client ID and secret are never written in this repository:
  `FG_APP=educateos-google forge secret set CLIENT_ID <id> --stage production` and
  `FG_APP=educateos-google forge secret set CLIENT_SECRET <secret> --stage production` (or with
  `--stdin`, to keep the secret out of shell history).
- **Access.** The redirect lands on the router's hostname, behind the instance's Access application.
  The user's browser already holds an Access session there, so no bypass is needed.
- **Not configured.** The Gmail and Chat new-message hooks (`PUBSUB_CHAT_TOPIC`,
  `PUBSUB_GMAIL_TOPIC`, `PUBSUB_PUSH_SERVICE_ACCOUNT`) are left unset, so hooks are refused and
  everything else works. Turning them on also needs an Access bypass for
  `/gatekeeper/google/pubsub` (see the package README).
- **ForgeGraph.** App `educateos-google`, stage `production`, one `cloudflare-workers` target
  `gatekeeper-google` on hetzner-master: `workerName` `gatekeeper-google`, `appDir`
  `packages/gatekeeper-google`, `configPath` `packages/gatekeeper-google/wrangler.production.jsonc`,
  the `buildCommand` and `deployCommand` in the table above, `syncSecrets: true`, and
  `healthCheckUrl` `https://schoolos.gmac.io/healthz`.
- **Bring-up.** Set both secrets, then deploy `gatekeeper-google` first (for the first deploy,
  before this change is on `main`, with `--ref` at the change's commit). Only then may
  `workshop-backend` and `router` deploy with their new `GATEKEEPER_GOOGLE` binding; a deploy of
  either before the Worker exists is rejected.

## The Clever connector

SCHO-282 installs the Workshop's Clever connector, `gatekeeper-clever` (package
`@educateos/gatekeeper-clever`), mounted at `https://northfield.educateos.io/gatekeeper/clever`.
A person signs in with Clever; agents then read the sections they teach or are enrolled in, their
rosters, and LMS Connect assignments and grades, with every change waiting for approval (see the
package README).

- **Which Clever.** The demo has no real Clever district. The connector is pointed at the provider
  fakes Worker's Cedar Valley district (`sites/educateos-demo-fakes`): `CLEVER_API_BASE` and
  `CLEVER_OAUTH_BASE` are both `https://fakes.demo.educateos.io/cedarvalley/clever`. The fake has no
  sign-in page, so `CLEVER_LOGIN_HINT_FORM=true` makes the connector ask who to sign in as and pass
  it as `login_hint`. Anyone who can reach the connect flow can therefore be any of Cedar Valley's
  synthetic people, administrators included; that is the fakes' design and holds no real data.
- **Redirect URI.** `https://northfield.educateos.io/gatekeeper/clever/oauth`, listed in the fakes
  Worker's `OIDC_REDIRECT_URIS`. As for Google, it lands behind the instance's Access application,
  where the user's browser already has a session.
- **Secrets** (app `educateos-clever`, stage `production`, all with `--stdin`):
  `CLIENT_ID` and `CLIENT_SECRET` are `clever.oidc.clientId` and `clever.oidc.clientSecret` from the
  fakes Worker's `GET /_admin/cedarvalley/credentials`; `CLEVER_DISTRICT_TOKENS` is
  `{"<district id>":"<clever.districtToken>"}`, the district ID from `GET <base>/v3.1/districts`
  with that token. All of them derive from the fakes Worker's `FAKES_SECRET`: rotating it means
  setting these again.
- **ForgeGraph.** App `educateos-clever`, stage `production`, one `cloudflare-workers` target
  `gatekeeper-clever` on hetzner-fg: `workerName` `gatekeeper-clever`, `appDir`
  `packages/gatekeeper-clever`, `configPath` `packages/gatekeeper-clever/wrangler.production.jsonc`,
  the `buildCommand` and `deployCommand` in the table above, `syncSecrets: true`, and
  `healthCheckUrl` `https://northfield.educateos.io/healthz`.
- **Bring-up.** As for Google: set the secrets, deploy `gatekeeper-clever` first (`--ref` at the
  change's commit, before it is on `main`), and only then let `workshop-backend` and `router` deploy
  with their new `GATEKEEPER_CLEVER` binding.

## The PlayTrek connector

#491 adds the Workshop's PlayTrek connector, `gatekeeper-playtrek` (package
`@educateos/gatekeeper-playtrek`, vendor ID `playtrek`), mounted at
`https://northfield.educateos.io/gatekeeper/playtrek`. A person signs in to their own PlayTrek
account; agents then call PlayTrek's MCP tools, read-only ones straight away and every other one
after approval (see the package README).

- **Pinned endpoint.** `PLAYTREK_MCP_URL=https://playtrek.ai/mcp`, a plain var in
  `schoolos-gmac-io.ts`. It is the connector's only resource type, and a grant for any other URL is
  refused. Unlike `gatekeeper-mcp` (any `https://*` endpoint), that makes it safe to grant to
  teachers.
- **No secrets.** PlayTrek supports dynamic client registration and PKCE, so the connector
  registers itself on the first connect. The OAuth redirect URI it registers is
  `https://northfield.educateos.io/gatekeeper/playtrek/oauth`, behind the instance's Access
  application, where the browser already has a session.
- **Who may connect it.** The instance's capability policy is the district's
  `DISTRICT_CONFIG.workshopPolicy` (Northfield's, the one district this Workshop is bound to). To let
  teachers connect and use it for themselves, an administrator adds this grant and redeploys the
  district Worker so the secret syncs:

  ```json
  "teacherConnectors": [
    { "vendorId": "playtrek", "resourceUrlPatterns": ["https://playtrek.ai/mcp"] }
  ]
  ```

  appended to any existing `teacherConnectors` entries (Google's Classroom Course, for example).
  Only active staff with a teacher or co-teacher role in force qualify; students and school
  administrators who teach nothing fall through to the district-administration rules. Never grant
  `gatekeeper-mcp` (`vendorId` `mcp`) this way. Riverbend has no Workshop of its own: its `/ai`
  page links to Northfield's, and its `DISTRICT_CONFIG` has no `workshopPolicy`, so nothing is set
  there. A Riverbend teacher reaches the connector only with a principal in Northfield's district,
  or once Riverbend runs its own Workshop with this same grant in its policy.
- **How users get it.** As for Google: the backend offers it once it has the `GATEKEEPER_PLAYTREK`
  binding, and each person connects their own account from the Connectors page unless an admin
  turns the connector off in the `/admin` Gatekeepers panel. Nobody is provisioned an account.
- **ForgeGraph.** App `educateos-playtrek`, stage `production`, one `cloudflare-workers` target
  `gatekeeper-playtrek` on hetzner-fg: `workerName` `gatekeeper-playtrek`, `appDir`
  `packages/gatekeeper-playtrek`, `configPath`
  `packages/gatekeeper-playtrek/wrangler.production.jsonc`, the `buildCommand` and `deployCommand`
  in the table above, `watchPathsFile: deploy/watch-paths.json`, and `healthCheckUrl`
  `https://northfield.educateos.io/healthz`. It has no secrets, so it does not sync them.
- **Bring-up.** As for Clever, without the secrets:
  1. Create the ForgeGraph app and target above.
  2. Deploy `gatekeeper-playtrek` (`--ref` at the change's commit, before it is on `main`).
  3. Only then deploy `workshop-backend` and `router` with their new `GATEKEEPER_PLAYTREK` binding;
     a deploy of either before the Worker exists is rejected.
  4. Add the `teacherConnectors` grant above to the district's `DISTRICT_CONFIG` and redeploy the
     district Worker. This can happen at any point; until it does, only district administrators
     may connect PlayTrek.

## Google sign-in

SCHO-215 lets staff and students sign in to the instance and the district with their Workspace for
Education accounts. It is configured in Cloudflare Access only; neither Worker changes, because the
district keys people by Access subject.

- **Identity provider.** "Google (EducateOS demo)", type Google Workspace, restricted to the
  `gedu.demo.educateos.io` domain, using the connector's OAuth client above. The client lists
  `https://gmacko.cloudflareaccess.com/cdn-cgi/access/callback` as an authorized redirect URI.
  Creating or editing identity providers needs the Cloudflare dashboard (or an API token with
  Access identity-provider rights); the workspace token is refused.
- **Policy.** The reusable allow policy "EducateOS demo Google accounts" includes the email domain
  `gedu.demo.educateos.io` and requires the login method to be that identity provider, so a
  one-time PIN sent to a domain address does not satisfy it. It is attached, after the existing
  policies, to both the instance's and the district's Access applications.
- **What refuses an outside account.** Google itself: the provider passes `hd`, so its sign-in page
  only accepts the domain's accounts (another organization's address gets "Couldn't find this
  account"), and the Internal consent screen admits no one else.
- **New accounts and Google's login challenge.** A new account's first sign-in can be met by
  Google's "Verify it's you" phone challenge, which only a phone number satisfies; a recovery email
  is not offered, and an admin's "Turn off for 10 minutes" did not lift it (2026-10-26). The person
  completes it once from their own phone. "Use employee ID" (Admin console, Security,
  Authentication, Login challenges) with an employee ID on the account may replace it, but the
  phone was still required within minutes of turning it on.
- **After signing in.** The instance creates the Workshop user. The district shows "you haven't been
  added to this school yet" until an administrator adds the person under Manage classes and people,
  with "Signs in through" set to the Access team and the Access subject as the sign-in ID.

## The EducateOS connector

SCHO-218 installs the EducateOS connector, `gatekeeper-educateos` (package `@educateos/gatekeeper`),
mounted at `https://schoolos.gmac.io/gatekeeper/educateos`. Every person's agents get the
district's school tools as the `SCHOOL` binding, every write waiting for a person (see the package
README). It takes no OAuth client.

- **How users get it: by default.** The Workshop signs people in as district principals
  (`principalBinding: "resolver"`), so it provisions each person's School account itself, bound to
  their own principal through a single-use owner ticket from the district (the package README,
  "How a person gets an account"). Two settings make that everyone's default, and both are set on
  this instance:
  - `DISTRICT_CONFIG.workshopPolicy.personalConnectors` lists `educateos`, so the district's
    capability policy lets every active staff member and student have their own account. Without
    it, only district administrators may.
  - In `/admin` → Gatekeepers, **EducateOS** is **Enabled**: every user has the account, in every
    chat, and cannot remove it. **Optional** would offer it instead, switched on in onboarding and
    on the Connectors page; **Disabled** offers it to no one.
- **The district binding.** Its `EDUCATEOS_DISTRICT` is the district Worker's `DistrictSchoolTools`
  entrypoint. The generator refuses to emit the connector for an instance with no district.
- **Access.** The connect page is on the router's hostname, behind the instance's Access
  application, so the assertion the browser carries there is for the *instance's* audience, and
  the connector hands that request to the district's `authenticate`. The district accepts it only
  because its `CF_ACCESS_AUD` lists both audiences, comma-separated: the district application's
  first, then the instance's. The two applications are on the same Access team, so a person's
  `sub` is the same in both and resolves to the same principal. Test identities must be admitted
  by both applications' policies. Set it with
  `FG_APP=educateos-district forge secret set CF_ACCESS_AUD --stage production --stdin`, entering
  `<district application AUD>,<instance application AUD>`.
- **ForgeGraph.** App `educateos-gatekeeper`, stage `production`, one `cloudflare-workers` target
  `gatekeeper-educateos` on hetzner-fg: `workerName` `gatekeeper-educateos`, `appDir`
  `packages/gatekeeper-educateos`, `configPath`
  `packages/gatekeeper-educateos/wrangler.production.jsonc`, the `buildCommand` and `deployCommand`
  in the table above, and `healthCheckUrl` `https://schoolos.gmac.io/healthz`. It has no secrets,
  so it does not sync them.
- **Bring-up.** In this order, because a deploy that binds a Worker that does not exist yet is
  rejected, and because the district must accept the instance's audience before anyone connects:
  1. Deploy `educateos-district-worker` with SCHO-218's district change (PR #108). That change reads
     `CF_ACCESS_AUD` as a list, so the district's current single audience keeps working.
  2. Set the district's `CF_ACCESS_AUD` to both audiences (above), and deploy it again so the
     secret is synced. Do not set the list before step 1: earlier code reads the whole value as
     one audience, which would lock everyone out of the district.
  3. Deploy `gatekeeper-educateos`. For the first deploy, before this change is on `main`, use
     `--ref` at the change's commit.
  4. Only after that, deploy `workshop-backend` and `router` with their new `GATEKEEPER_EDUCATEOS`
     binding. A deploy of either before the Worker exists is rejected.

## Native EducateOS sign-in

The native session handoff returns to `https://mobile.educateos.io/oauthredirect`, an app-owned
HTTPS endpoint. The phone must have both the `applinks:mobile.educateos.io` and
`webcredentials:mobile.educateos.io` associated-domain entitlements. The callback host publishes
both associations for `P4SWQXAB5H.io.educateos.mobile` and the preview and dev builds
(`P4SWQXAB5H.com.gmacko.educateos.preview`, `P4SWQXAB5H.com.gmacko.educateos.dev`) without
Cloudflare Access protection.

After changing this callback, deploy both `workshop-backend` (the encrypted session redirect) and
`router` (the confirmation UI and frontend auth callback). Building a new phone app alone does not
update the school server. Verify CI for the exact deployment revision and preserve the ancestry of
the serving production revision; a green PR check does not establish CI for its merge commit.
