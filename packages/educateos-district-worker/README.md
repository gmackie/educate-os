# EducateOS district Worker

`@educateos/district-worker` (SCHO-171) deploys the district application
(`@educateos/district-app`) as a Cloudflare Worker. Its state survives restarts and deploys. It
serves the district's `/api` surface, and the `EDUCATEOS_DISTRICT` entrypoints that the AI call guard
and the EducateOS gatekeeper take. Maturity: workerd-tested, not deployed
([maturity.md](../../docs/educateos/maturity.md)).

## Optional Workshop assessment release binding

Assessment pinning, reading and submission require `WORKSHOP_ASSESSMENT_RELEASES`, an
installer-created service binding to the trusted Workshop's named `WorkshopAssessmentReleases`
entrypoint. There is no hostname/URL supplied by a teacher, student or Blueprint. Cloudflare's
binding capability authenticates this district's access; the entrypoint has no HTTP route and
no write, principal, tenant-switch or callback method. Grant this binding only to district Workers
that should read that Workshop's published releases. The district sends only the Blueprint ID and
exact Git commit, never its rubric, credentials, artifacts or student records.

The deployed source of truth stays `cloudflare.config.ts`. After bootstrap, add this entry to its
`env` map (using the actual trusted backend Worker name):

```ts
WORKSHOP_ASSESSMENT_RELEASES: bindings.worker({
  worker: "schoolos-workshop-backend",
  exportName: "WorkshopAssessmentReleases",
}),
```

Run `pnpm configs:generate` and regenerate any instance-specific production configuration through
its generator; never edit the committed generated Wrangler files by hand. The hosted installer
does not automatically add this optional binding yet. Deploy/install configuration must explicitly
preserve it on future district updates. Do not point it at a publisher-controlled proxy.

For a fresh account, first deploy the district without this binding, then the EducateOS gatekeeper,
Workshop backend and router in their usual order. Finally add the reverse binding and redeploy the
district. This avoids the initial circular service-name dependency; throughout bootstrap assessment
operations fail closed. On an existing installation, deploy the backend entrypoint first and then
the district with the binding. No deployment is part of this change.

The entrypoint reuses Workshop's verified R2 Git pack reader and checks that the Blueprint still
has a published KV record. The district independently recomputes the returned source SHA-256 and
strict public assessment definition digest and compares them with its immutable reviewed pin;
local signed-rubric authority remains separate. Verification runs again on use, including applying
an approved submission. Missing binding, removed publication, missing/corrupted pack, wrong commit,
digest mismatch or unavailable upstream refuses the operation. There is no cached-success fallback.

Workshop currently treats every published Blueprint ID as public read authority, including
unlisted/opaque IDs. This entrypoint follows that existing rule; it does not export private Gadget
state or invent private Blueprint permission semantics. A district that needs private releases
must leave this integration disabled until Workshop provides an appropriate ACL capability.
Verification establishes the source from the configured Workshop, not a cryptographic identity
of the human publisher or independent human authorship of student code. Publication approval and
the teacher's review remain necessary.

To offboard, remove the district's binding and redeploy: new verification/submission attempts fail
closed while existing immutable district evidence remains available under district policy. Revoke
connected school accounts and memberships through their existing controls; removing a Blueprint
publication also disables its verification. Changing the trusted Workshop is a security-sensitive
installer operation: existing pins can work only if exact IDs, commits and bytes match there;
review new releases on new assignments rather than silently retargeting an assignment.

## Layout

- `src/district.ts` composes one district over its Durable Object's storage: the stores, the
  application, and the academic directory's operations as school tools with a durable approval
  queue. It imports nothing Workers-only, so `tsc` checks it against the web-standard surface with
  the libraries it composes (ADR-0009).
- `src/district-object.ts` is `DistrictObject`, the Durable Object around it. `src/worker.ts` has
  the fetch handler and the entrypoints. Both import `cloudflare:workers`, and the Workers typings
  reject the web-standard sources they compose, so they are checked by running them, like the other
  EducateOS workerd suites. capnweb-validate builds their RPC validators from a Workers-typed program,
  `tsconfig.validate.json`.
- `src/config.ts` is the `DISTRICT_CONFIG` schema. `src/access.ts` is the Access verifier.
- `src/mail.ts` is the district app's `MailSender` over the `SEND_EMAIL` binding, and
  `src/schedule.ts` names the Cron Triggers and the job each runs (SCHO-189).

## Storage: one SQLite Durable Object per district

`DistrictObject` is named by the district ID and reached through `ctx.exports`, so it needs no
binding. It holds every `DistrictAppStores` member in its SQLite storage
(`durableDistrictStores` in `@educateos/district-app/durable-stores`). Where a domain package has its
own Durable Object store, that store is used: workspaces, assessment records, CI runs, the Content
Studio, the catalog mirror, the AI ledger and the policy audit trail. The academic directory uses
`@educateos/academics/durable-object-store`, which keeps the same rows and tables as
`D1AcademicStore`. Guardian relationships and invitations (SCHO-188) and the identity-link log
(`@educateos/identity-links/durable-object-store`) are kept there too. The rest are implemented in
`durable-stores.ts`. All of them use prefixed table
names, and each commits in its own `transactionSync`.

- **Why one object.** Every store is optimistic: a commit names the version it was planned against.
  In one object, each store's version check and write share one synchronous transaction, and the
  stores that cache what they read stay correct, because the object is their only writer. The cost
  is throughput: one object serves the whole district, which suits a pilot district.
- **What is not atomic.** No transaction spans two stores. A submission writes artifact records,
  then assessment records. A roster apply writes the directory, then the roster sources, then the
  workspace grants. Each store commits in turn, as it does over the in-memory stores. The object
  can serve other requests between those commits, so a request planned against a replaced version
  fails with `conflict` and is retried.
- **No D1, no R2.** The hosted deploy service rejects `$D1_<B>_ID` tokens it does not know
  (SCHO-138), and a service's R2 placeholders are no better established. So the directory sits in
  D1-shaped tables inside the object, and revision content that would be an R2 object is stored in
  1 MiB SQLite parts (`DurableObjectBlobBucket`). A Durable Object holds 10 GB, so this suits
  documents, not video. To move later, declare the database and bucket in `cloudflare.config.ts`,
  then copy the `academic_*` rows into a D1 database built from `educateos-academics/migrations`
  and the `educateos_artifact_blob*` objects into R2 by key. After that, construct `D1AcademicStore`
  and a real R2 bucket in `durableDistrictStores`' place.
- **Tables from before the rename (SCHO-232).** The EducateOS rename moved every store's tables from
  `schoolos_*` to `educateos_*`. Each store recovers its `schoolos_*` rows on first use, inside the <!-- rename-educateos: keep -->
  transaction that creates its tables (`@educateos/contracts/legacy-tables`): the rows are copied in
  by the store's rule for conflicts with rows written since, and the legacy table is renamed to
  `schoolos_<name>_premigration`, a backup that is never dropped. A merge the store cannot make <!-- rename-educateos: keep -->
  safely (two personal workspaces for one person, a merged state that breaks its invariants) is
  refused and rolled back, and that store fails until the conflict is resolved by hand.
- **Seeding.** On first start, the directory is seeded from `DISTRICT_CONFIG.directory`. After that
  the stored directory is kept, and a configuration that names another district is refused.

## Sign-in

`/api` requests and the gatekeeper's `authenticate` are verified the way the kernel verifies them
(`verifyCfAccessJwt` in workshop-backend). The `cf-access-jwt-assertion` header is checked with
RS256 against the Access team's published certs, `CF_ACCESS_ISS` and the audiences
`CF_ACCESS_AUD` lists. The verified claims then go through `identityFromAccessPayload`
(`@educateos/identity`), and the identity is resolved through the district's own directory. A
request with no valid assertion proves no one. The district must list `CF_ACCESS_ISS` in its
`trustedIssuers`.

`CF_ACCESS_AUD` is a comma-separated list of Access application audience tags; entries are trimmed
and empty ones ignored, and an assertion for any listed application is accepted. Usually it holds
two:

- the district's own application, in front of its hostname and `/api`;
- the instance's Workshop application, when the instance runs the EducateOS connector
  (`gatekeeper-educateos`). Its connect page is served on the Workshop's hostname, so the browser's
  assertion there is for the Workshop's application, and the connector hands that request to
  `authenticate` (SCHO-218).

Both applications must be on the same Access team (one `CF_ACCESS_ISS`), so a person's `sub` is the
same in each and resolves to the same principal. Listing the Workshop's audience means anything
that holds a person's Workshop assertion can sign in to the district as them; Access issues that
assertion only to the person's own browser, and the Workshop itself is already trusted with it. A
district with no connector lists its own audience alone.

### Clever (SCHO-203)

A district that signs in through Clever sets `DISTRICT_CONFIG.cleverSso` (`districtId`, Clever's ID
of the district, and optionally the `issuer` its identity links name, `https://clever.com` by
default). A sign-in whose Access token carries Clever's claims (passed through by an Access OIDC login
method for Clever, including `multi_role_user_id`) is then resolved by the Clever user ID, and a
person's token without them is refused. Access tokens do not say which login method was used, so the
district's Access application must offer Clever as its only login method for people.

Clever's portal ("Instant Login") sends people to the app's first redirect URI with a code and no
`state`, which Access refuses, so the district Worker serves no launch route of its own. Portal
launches go through the one shared URL `https://educateos.io/clever/launch` (SCHO-249), which
redirects to the district registered for the user's Clever district, where Access starts its own
Clever sign-in. A self-hosted install registers its own landing page as the first redirect URI
instead (see ADR-0013).

## Demo showcase (SCHO-326)

`src/showcase.ts` lets a district administrator of a demo district seed the K-12 showcase
(`NORTHFIELD_SHOWCASE`) inside the district and link presenters' Access sign-ins to its personas, at
`/api/demo/showcase/*`. It is on only when `DISTRICT_CONFIG.demo.showcase` and the `DEMO_SHOWCASE`
var name the same showcase. Only the generated demo configs in `scripts/production` set that var.
Everywhere else `/api/demo/*` is 404. Seeding keeps the fixture's IDs under the live district's ID
and only appends. A persona's sign-in can be linked, moved or freed, but never taken from anyone who
is not a persona. The routes, the gate and the live procedure are in
[demo-districts.md](../../docs/educateos/runbooks/demo-districts.md#the-k-12-showcase-scho-326).

### Demo operator seed (SCHO-326)

`src/demo-operator.ts` serves `GET /api/demo/operator/status` and `POST /api/demo/operator/seed`,
which seed a standalone demo district (riverbend, prairie, cedarvalley, lakeshore, harbor) with its
fixture roster and the bundled middle school starter pack without anyone's Access sign-in: the
caller brings `authorization: Bearer <DEMO_OPERATOR_TOKEN>`, and the district runs
`@educateos/harness/demo-district` in-process as its own seeded district administrator through
`serveAs`. They are 404 unless the demo gate above holds and the `DEMO_OPERATOR_TOKEN` secret (32 or
more characters) is set. See
[demo-districts.md](../../docs/educateos/runbooks/demo-districts.md#seeding-without-a-sign-in-operator-token).

## Point-in-time recovery (SCHO-373)

`src/recovery.ts` serves `GET /api/recovery/bookmark[?at=<time>]` and `POST /api/recovery/restore`
(`{ districtId, bookmark }`), which restore the district object's SQLite storage to any moment in
the last 30 days with the platform's bookmarks (`getBookmarkForTime`, `onNextSessionRestoreBookmark`,
then `ctx.abort()` 250 ms after answering). The restore answers the bookmark that undoes it. The
routes are served before the district application starts, so a district that no longer starts can
still be restored. They are 404 unless the `RECOVERY_TOKEN` secret (32 or more characters) is set,
and each request needs that token and a verified Access assertion. Local workerd hands out the
current bookmark but refuses the rest (it keeps no history), so the tests drive the restore over a
recording storage. See [backup-and-restore.md](../../docs/educateos/runbooks/backup-and-restore.md).

## Entrypoints

| Entrypoint | For | Contract |
| --- | --- | --- |
| default `fetch` | browsers, behind Access | `/api/*`, and `/healthz` (a liveness probe with no sign-in, which reads nothing); everything else is 404 |
| `DistrictGuardDirectory` | the AI call guard's `EDUCATEOS_DISTRICT` | `GuardDirectoryPort` (`guardSubject`, `admittedSubject`, `ledgerDirectory`) over `DistrictApp.guardDirectory` |
| `DistrictSchoolTools` | the EducateOS gatekeeper's `EDUCATEOS_DISTRICT` | `SchoolToolService` over the directory's operations; every agent call waits for a person in the object's approval queue. Its `serveAs` serves the `/api` surface for a principal the gatekeeper verified, for its school pages (SCHO-218) |
| `DistrictApi` | the release's backend binding, `EDUCATEOS_DISTRICT_API` | the same `/api` surface; holding it grants nothing |
| `DistrictPrincipalResolver` | the Workshop backend's `PRINCIPAL_RESOLVER` and `PRINCIPAL_MIGRATION` (SCHO-259), unbound until a cutover | the kernel's `PrincipalResolver` (`resolveAccessSignIn`: a verified Access `iss` and `sub` to the linked principal, else `unauthenticated`) and `PrincipalMigrationDirectory` (`matchEmailKeyedUsers`, over `planEmailKeyedMigration`). It trusts the caller's verification, so only the Workshop backend may hold it. A Clever district resolves no sign-in through it, since the seam carries no Clever claims |

## LTI 1.3 Tool (SCHO-177)

With `LTI_TOOL_ORIGIN` set (an https origin, no trailing slash), `src/lti.ts` serves the district as
an LTI 1.3 Tool: `@educateos/lti`'s broker and handlers over `@educateos/lti-district`'s stores in the
district's object, and the administrators' operations at `/api/lti/*`. Unset, `/lti/*` and
`/api/lti/*` are 404. The fetch handler passes `/lti/*` to the object; a deployment that serves the
UIs as assets must run the Worker first for `/lti/*` too.

`/lti/login`, `/lti/launch`, `/lti/jwks`, `/lti/deep-link` and `/lti/register` must be exempt from
Access (one bypass application for exactly those paths), because LMS users launch from their own
browsers with no Access session. `/api/lti/*` stays behind Access. The routes, what each is decided
as, and why each Tool path is safe without sign-in are in
[docs/educateos/lti.md](../../docs/educateos/lti.md#the-district-workers-tool-scho-177).

## Organization MCP endpoint (SCHO-174)

`DISTRICT_CONFIG.mcp` turns on the district's `/mcp` endpoint for external MCP clients. It is
absent by default, and then `/mcp` and `/.well-known/oauth-protected-resource[/mcp]` are 404. It
stays off in every `scripts/production/*` config until the district's authorization server (Nathan)
issues tokens for it (NATH-6). With it set, the fetch handler passes those three paths to the
district's object. The object serves them with `@educateos/external-mcp`, which provides:

- `createSchoolMcpApi`: MCP 2026-07-28 and 2025-11-25 through the pinned SDK, plus RFC 9728 metadata;
- `DelegatedResourceAuthority`: verifies tokens against `mcp.jwksUri` and resolves `(iss, sub)`
  through the live identity links;
- the curated `externalSchoolTools`.

`mcp` holds four settings:

- `origin`: the resource is `<origin>/mcp`, and that is every token's only audience;
- `issuer`: listed in the directory's `trustedIssuers`, with each teacher's subject linked under it;
- `jwksUri`: on the issuer's origin;
- `algorithms`.

Two more are optional. `profile` (default true) holds tokens to the
[delegated identity profile](../../docs/educateos/product-contracts/identity.md): this district in
`district`, `act`, 300 s at most, and the called tool's `lms:*` scope. `requireDpop` (default
`profile`) refuses tokens that are not DPoP-bound; bound tokens are accepted either way, with proof
`jti`s claimed in the object's OAuth storage.

Every call acts under the one delegation in force (IF-06) from the token's person to its
`client_id`, read from this object's delegation store. The call is bounded by that delegation's
ceiling and by the teacher's roster standing as it is now. Writes wait in the same approval queue
as the gatekeeper's. Revoking the delegation, deactivating the teacher or removing the link stops
the next call. With no delegation the endpoint answers 403; with a bad token it answers 401,
challenging with the metadata URL.

The three paths must be exempt from Access, because MCP clients bring their own bearer tokens. That
is a deployment step that comes with enabling the endpoint, not before. `__tests__/mcp.test.ts`
drives the endpoint end to end with the official client and a synthetic issuer.

## Configuration and release

The deploy inputs are in `deploy-inputs.json`. They are all vars:

- `DISTRICT_CONFIG`: JSON matching `DistrictWorkerConfig`. It has the seed `directory` (the district,
  its trusted issuers, and at least the administrators who will import the roster), and optional
  `authority`, `fundingPools`, `aiMonthlyDistrictCapUsdNano`, `cloudflareAccount`, `modelCatalog`,
  `approvedExternalHosts` and `retention`. Workers vars are limited in size, so the seed should be
  small. The roster arrives through `admin.applyRoster`.
- `additionalTrustedIssuers` adds explicitly configured HTTPS issuers to the stored directory at
  startup, including after initial seeding. Use this when enabling a new roster provider such as
  Classroom (`https://accounts.google.com`). It preserves all existing trust, people, roles and
  records, including trust added through LTI registration. Repeated starts are idempotent. Removing
  the setting does not revoke persisted trust. It creates no identity links and does not change
  Access JWT issuer, signature or audience verification. Only the deployment operator can set it;
  it is absent from district configuration revisions and browser inputs.
- `bootstrapAdmins` (SCHO-441) names the district's first administrators, who are not yet in the
  directory: `[{ "principalId": "prn_…", "displayName": "…", "email": "…" }]`, up to 20. The first
  verified person sign-in from a trusted issuer whose email matches exactly one entry (ignoring case)
  creates that principal, linked to that identity and holding `district-admin`, on every sign-in path
  (the LMS, school tools, LTI and the Workshop's resolver). An entry whose principal already exists is
  ignored, so each is created at most once and an existing link is never replaced. `launch-educate-os`
  writes these from the administrators' emails; see ADR-0003, "Bootstrap administrators".
- `authority` names who owns the directory: `"oneroster"` (the default), `"clever"` or `"local"`, or a full
  `AuthorityMap` for a mixed district. A district with no roster, such as a homeschool co-op, sets
  `"local"`: its administrators then create schools, terms, courses, sections and students and enroll
  them through the admin API (`admin.createCourse`, `admin.enroll`, `admin.createPrincipal` and the
  rest, SCHO-186), and a roster import is refused. A local principal is created with the Access
  subject that signs them in; inviting someone by email before they have signed in is not built yet,
  except for the district's first administrators (`bootstrapAdmins`, below).
  Administrators then correct a person's name, email or kind (`admin.updatePrincipal`), deactivate
  or reactivate them (`admin.setPrincipalStatus`), and make staff district administrators or take
  that away (`admin.grantDistrictAdmin`, `admin.revokeDistrictAdmin`, SCHO-212). The district always
  keeps one active administrator, and nobody can remove their own administration. Any district
  administrator, roster district or not, can rename the district (`admin.renameDistrict`, `POST
  /api/admin/district`, SCHO-344): `directory.district.name` only seeds the name on the Durable
  Object's first start, and the school manifest, every screen and the calendar feed read the stored one.
- `CF_ACCESS_ISS` and `CF_ACCESS_AUD` (a comma-separated list, see [Sign-in](#sign-in)).
- `CLEVER_DISTRICT_TOKEN` (optional secret, SCHO-203): the district-app token Clever issued for the
  district, for the scheduled Clever roster sync. It is not a deploy input (the wizard requires every
  input, and most districts have no Clever roster); set it with `wrangler secret put` or the
  deployment's secret sync. With it, `DISTRICT_CONFIG.authority` should be `"clever"` (the Clever
  roster owns every record type, as `external:clever`) and `DISTRICT_CONFIG.rosterServicePrincipalId`
  names the `service` principal, granted district administration, that the sync acts as.
- `DEVICE_TOKEN_SECRET` (optional secret, SCHO-261): at least 32 random characters, the key device
  access tokens are MACed with. Without it device sign-in is off and `/api/m/*` answers 503
  `device-auth-unavailable`. It is not yet a deploy input; production sets it at the one-origin
  cutover. The device credential protocol is in
  [docs/educateos/mobile.md](../../docs/educateos/mobile.md#device-credentials-scho-261).
- `CF_ANALYTICS_TOKEN` (optional secret, SCHO-263), with the vars `CF_ACCOUNT_ID`,
  `ANALYTICS_SCRIPTS` (the district's Worker names, comma-separated) and `ANALYTICS_ZONE_TAG`
  (optional): a read-only Cloudflare API token (Account Analytics Read, Access: Audit Logs Read,
  Workers Scripts Read) that `GET /api/ops/analytics` reads Cloudflare's GraphQL Analytics API and
  Access authentication logs with. Without the token or account, that route answers 501
  `analytics-not-configured`. Not yet a deploy input. See
  [docs/educateos/admin.md](../../docs/educateos/admin.md#the-district-side).
- `MARKETPLACE_TRUST` (optional var, SCHO-209): the release keys, public halves only, that
  marketplace listings are verified against, as `ReleaseTrust` JSON from `@educateos/releases`. An
  administrator installs a curriculum pack by posting the listing bundle they downloaded to
  `admin.installMarketplacePack`; the district checks its publisher credential against these keys,
  the listing against the publisher's key and the content against its digest, all offline, and
  never fetches anything from educateos.io. Unset, every install answers 503 `unavailable`; a
  malformed value fails the start. The demo districts pin the project's demo release keys
  (`DEMO_MARKETPLACE_TRUST` in `scripts/production/demo-districts.ts`). Not yet a deploy input.
- `COURSE_LIBRARY_TRUST` (optional var, SCHO-331): the OCS publishers whose signed course bundles
  the district's course library imports, as `PublisherTrust` JSON from `@educateos/ocs`
  (`{ "localDomains": [], "publishers": [{ "domain", "keys": [{ "keyId", "publicKey" }] }] }`,
  public keys only, each publisher's keys pinned to its domain). An administrator imports a
  course by posting its bundle to `admin.importCourseBundle` (or with the console's Course library
  screen); every part's digest and signature is checked against this pin, and checked again as the
  district's library stores it. Unset, every import answers 503 `unavailable`; a malformed value
  fails the start. The demo districts and schoolos.gmac.io pin the educateos.io key from
  `curriculum/educateos.io/publisher.json` (`EDUCATEOS_COURSE_LIBRARY_TRUST` in
  `scripts/production/demo-districts.ts`). Not yet a deploy input. See
  [docs/educateos/course-library.md](../../docs/educateos/course-library.md).
- `PRODUCT_ANALYTICS` (optional var, SCHO-350): the self-hosted analytics service (Dataflare) the
  district's pages may send usage events to, as `ProductAnalyticsDeployment` JSON from
  `@educateos/district-app` (`{ "host": "<https origin>", "project": "<id>" }`). Naming it turns
  nothing on: a district administrator decides with `admin.setProductAnalytics` (policy-decided and
  audited, stored on the district; absent means off), and only then does `GET
  /api/me/product-analytics` tell signed-in pages where to send events. It never appears in the
  public school manifest, which the phone app validates strictly. Unset, analytics cannot be turned
  on; a malformed value fails the start. Only the demo districts set it, Northfield
  (schoolos.gmac.io) included (`DEMO_PRODUCT_ANALYTICS` in `scripts/production/demo-districts.ts`);
  no customer district until the student-data legal review (DATFLR-3). Not a deploy input.
- `DATA_JURISDICTION` (optional var, SCHO-374): `us` names the district's Durable Object in
  Cloudflare's US jurisdiction (`src/jurisdiction.ts`,
  [ADR-0015](../../docs/educateos/adr/0015-us-data-jurisdiction.md)). The installer sets it on a new
  install; no ForgeGraph config does. Unset, the object is unpinned, as every district deployed before
  ADR-0015 is. Never set it on an existing district: the same name in `us` is a different, empty
  object. Local workerd doesn't implement jurisdictions, so a district with it set can't run in
  `pnpm dev-server` or the tests. `DATA_JURISDICTIONS_SUPPORTED` (`us`, in the config) tells the
  installer this release reads it.
- `LTI_TOOL_ORIGIN` (optional): the LTI Tool's public origin (see [LTI 1.3 Tool](#lti-13-tool-scho-177)).
- `LTI_PLATFORM` (optional): `on` also serves the district as an LTI 1.3 Platform for third-party tools (SCHO-179, `src/lti-platform.ts`), at `LTI_TOOL_ORIGIN`. Any other value, or unset, leaves it off, as every production configuration does. See [docs/educateos/lti.md](../../docs/educateos/lti.md#educateos-as-an-lti-platform-scho-179-if-10).
  It is not yet a deploy input, so the installer does not offer it; the schoolos.gmac.io production
  config sets it from the district hostname.
- `email` (optional, in `DISTRICT_CONFIG`): `from`, an address on a domain the district has
  onboarded to Cloudflare Email Service in this account, an optional `fromName`, and an optional
  `appUrl` linked from every email. Without it, or without the binding, nothing is emailed.
- `discussionScreening` (optional, in `DISTRICT_CONFIG`, SCHO-305): the Hall Monitor `tenantId`,
  pinned `profileId` and `revision`, and `costCenterId` students' discussion posts are screened
  under, through a `HALL_MONITOR` service binding to Hall Monitor in the same account (SCHO-308),
  or else at `HALL_MONITOR_URL`, either way with service tokens signed by `HALL_MONITOR_SIGNING_KEY` (a secret:
  a private Ed25519 or P-256 JWK) for `HALL_MONITOR_ISSUER` (and `HALL_MONITOR_AUDIENCE`, default
  `hall-monitor`). Configured but unreachable, every student post is refused as unavailable.
  Without it, each student post waits for a teacher's approval, flagged `screening_not_configured`,
  unless `unscreenedStudentPosts` is `"publish"`, which only synthetic demo districts should set.
  None of these is a deploy input yet, so the installer does not offer them.
- `clr` (optional, in `DISTRICT_CONFIG`, ADR-0009), with the secrets `CLR_SIGNING_KEY` and
  `CLR_RETIRED_KEYS`: Comprehensive Learner Record issuance. See
  [Comprehensive Learner Records](#comprehensive-learner-records-adr-0009).

## Comprehensive Learner Records (ADR-0009)

A district that sets `DISTRICT_CONFIG.clr` (`origin`, its own public https origin; an optional
`issuerName`, defaulting to the district's name; and an optional `selfService`, below) and the
`CLR_SIGNING_KEY` secret issues CLR 2.0
credentials (`src/clr.ts`, `DistrictClrIssuer` in `@educateos/portability`). Missing either, a CLR
request answers 503 `unavailable` and the public paths below answer 404.

- `CLR_SIGNING_KEY` (secret): the active issuing key, a private Ed25519 JWK (`kty`, `crv`, `x`,
  `d`) with its `kid`. It is dedicated to credentials, separate from the fleet and Hall Monitor
  keys. A malformed key, or an `x` that is not `d`'s public half, fails the district's start.
- `CLR_RETIRED_KEYS` (secret or var): a JSON array of the public JWKs (each with its `kid`) of the
  keys the district rotated away from. They stay published so what they signed still verifies.
  Mark a compromised key `"revoked": true`: it stays published, but nothing it signed verifies,
  and the district reissues. A private `d` here fails the start.
- To rotate yearly: generate a new key, put the old one's public JWK first in `CLR_RETIRED_KEYS`,
  and set `CLR_SIGNING_KEY` to the new one. Never remove a retired key.

In a district that offers self-service (`selfService: "eligible-learners"`, below), a student
takes their CLR with `student.exportClr` (`POST /api/student/archive/clr`): their archive
is exported exactly as `student.exportArchive` exports it, as themselves, and the issuer signs over
the learner it is about. The learner is identified by the roster's `sourcedId`, salted and hashed
per credential; a student no roster imported gets none. Each class of a completed term with a
teacher-approved official grade is asserted as a course completion, never the grade, and each
competency a teacher of the class marked attained (`teacher.recordCompetencyAttainment`, below) as
a competency aligned to its CASE item.

The request body's `mediaType` picks the proof: `application/vc+jwt` (the default, a compact
EdDSA VC-JWT) or `application/vc+ld+json` (the JSON-LD credential, it and each nested achievement
carrying an embedded `eddsa-rdfc-2022` Data Integrity proof, canonicalized with the CLR 2.0, Open
Badges 3.0 and VC 2.0 contexts bundled in `@educateos/portability`, never fetched). Its
verification method is `<origin>/credentials/issuer#<kid>`, which the issuer profile lists as a
`Multikey`.

Who requests it (ADR-0009: below the district's self-consent age, a guardian requests and holds
it). EducateOS holds no birth dates, so a learner is a minor when an active guardian relationship,
within its dates, records that the guardian needs no consent from them (`consent: not-required`,
the default for a relationship an administrator records):

- such a learner's `student.exportClr` is refused (403, audited as `clr.learner.guardian-held`);
- their guardian requests it with `guardian.childClr` (`POST /api/guardian/children/:studentId/clr`,
  same body), through that relationship in force (not suspended). The archive it is issued over
  holds none of the child's work, and it carries only the achievements of classes whose official
  grades the relationship lets the guardian read, each decided by the policy engine
  (`guardian.child.read`, audited with the relationship); the issuance is audited as
  `clr.guardian.issued` with the child's ID only;
- `selfService` says whether learners request their own. The default, `"none"`, refuses every
  learner's own request (403, `clr.learner.guardian-held`): since a minor whose guardian is not yet
  recorded looks like any other learner, no one is served on the strength of a missing record, and
  a minor's guardian requests theirs as above. `"eligible-learners"` serves every learner not
  recorded as a minor, for a district whose learners are old enough to consent or that records
  every minor's guardian.

Competency attainments (ADR-0009 A2) are recorded per class, by a teacher of it acting directly
over HTTP (`competency.attainment.teacher-direct`), for an actively enrolled student and one of the
learning goals the district approved for the class, with the student's own submissions to the
class as evidence, by ID only: `teacher.recordCompetencyAttainment`, `teacher.approveCompetencyAttainment`
and `teacher.withdrawCompetencyAttainment` under
`/api/teacher/offerings/:offeringId/competency-attainments`. A co-teacher, an administrator, or
any agent or MCP tool only suggests one (`competency.attainment.needs-teacher-review`): it is kept,
and asserted once a teacher approves it. A student never records one. Withdrawing keeps the record
and stops asserting it; a CLR already issued with it stays valid until an administrator revokes it.
Writes stop when the term is completed, as for official grades. A district
administrator revokes a credential by its `id` with `admin.revokeClr`
(`POST /api/admin/credentials/revoke`), audited as `admin.clr.revoked` with the credential's ID
only. The status list is kept in the district's object (`educateos_clr_status`: index, credential
ID, issue and revocation times, nothing about the learner).

Public, with no sign-in, so a deployment exempts them from Access (the one-origin installer does,
when `DISTRICT_CONFIG` has `clr`): `/.well-known/did.json` (the `did:web` document),
`/credentials/issuer` (the issuer profile), `/credentials/jwks.json` (the JWK Set; not
`/.well-known/jwks.json`, which the built-in MCP OAuth server serves with its own token keys) and
`/credentials/status/1` (the signed Bitstring Status List credential). A district that changes
hostname must keep the old one serving them, as `did:web` keeps no history.

## Email and scheduled jobs (SCHO-189)

Notification and family digest email leaves through the `SEND_EMAIL` binding, a
[Cloudflare Email Service](https://developers.cloudflare.com/email-service/) `send_email` binding
in the district's own account. EducateOS hosts no sender (ADR-0011). The binding is unrestricted,
because recipients are the district's own principals, read from its directory. The sender is
`DISTRICT_CONFIG.email.from`, and its domain must be onboarded to Email Service before mail is
accepted. The district app sees only the `MailSender` interface, so an SMTP relay or another
provider can replace the adapter in `src/mail.ts`.

Two Cron Triggers run the district's communication jobs (`src/schedule.ts`):

| Cron | Job |
| --- | --- |
| `7 * * * *` | Brings every active student's in-app notifications up to date (new announcements and assignments, work due within 48 hours and not submitted, released feedback and grades), then emails those owed an email, honouring each principal's preferences. Notifications are keyed by what they are about, so a rerun adds and sends nothing twice. |
| `0 14 * * SUN` | Sends the weekly family digest for the week starting the next morning. Each guardian's week is claimed in a send ledger before the send, so it goes out at most once; a provider refusal is retried on the next run. |

The hourly trigger also runs whichever roster sync is due (SCHO-203): the head configuration
revision's `rostering` names the provider (only `clever` is wired in the Worker), its
`identityMapping`, `schedule` and `removalHold`, and `rostering.clever` the Clever district. The
sync reads the live directory, keeps only its mirror, cursors and run history beside it, and
applies through the same importer as a CSV import. A sync that would deactivate a large share of
the roster is held: `admin.rosterSyncStatus` shows it, `admin.approveRosterRemoval` approves exactly
that removal, and the next sync applies it; `admin.runRosterSync` runs one now. Without a token, a
Clever roster configuration or a roster service principal, the job logs why and does nothing; a
failed sync never stops the notification job.

The scheduled handler hands each trigger to the district's object (`DistrictObject.runScheduled`).
An expression it does not know runs nothing.

The release lists the package in `SERVICE_PACKAGES` (`scripts/release/manifest-lib.ts`), which
makes it kind `service`, singleton, and absent from previews. The backend binds it as
`EDUCATEOS_DISTRICT_API` → `DistrictApi`. That binding is deliberately not either `EDUCATEOS_DISTRICT`
entrypoint, because each of those is for one consumer only.

## Not done yet

- **Cron Triggers on install.** The release manifest carries the two schedules as `crons`, but the
  district installer does not apply Cron Triggers yet (SCHO-148). Until it does, set them on the
  Worker by hand, or nothing is emailed on a schedule. In-app notifications still update whenever
  a student opens them.
- **Email Service.** The deploy service must learn the manifest's `send_email` binding type before
  it can install this Worker; the installer's manifest schema accepts it.

- **Routing.** Nothing routes browsers to the district's `/api`. The instance router sends `/api/*`
  to the Workshop backend. Until that changes, the district needs its own hostname behind an Access
  application.
- **Consumer bindings.** No installer binds the guard's or the gatekeeper's `EDUCATEOS_DISTRICT` to
  `DistrictGuardDirectory` or `DistrictSchoolTools`. The manifest can only describe a binding the
  backend gains (`backendBinding`). Binding the guard and the gatekeeper needs a manifest field that
  both `@educateos/installer` and the hosted deploy service learn.
- **Tools.** The school tools are only the academic directory's operations. Assessment and artifact
  tools are still to come.
- **Codex.** Published class Codexes are stored in the object (`DurableObjectCodexPublisher`), not
  mapped onto the Context gatekeeper.
- **Scale.** Artifact records are one chunked document per district. The pilot gate's restore notes
  already ask for versioning per artifact (SCHO-108).
- **Two ledgers.** When the guard is installed, it keeps its own ledger (`DistrictAiLedger`). This
  object keeps the district app's ledger, which `aiGovernor` and the admin AI reports read.

## Tests

`pnpm --filter @educateos/district-worker test:run` runs the workerd suite (`vitest.config.ts`). The
key is an RSA Access signing key generated for each run, and the test `DistrictObject` (in
`__tests__/worker.ts`) verifies against it. It also serves a synthetic web. Everything else,
storage included, is the deployed code.

- `district.test.ts` drives the Worker's own fetch handler. It applies a OneRoster import, has a
  teacher set up an assignment and a student submit, then restarts the object
  (`evictDurableObject`). It reads the roster's new student, the assignment, the submission and its
  content back, and checks the `academic_*` rows. It also calls both entrypoints over real service
  bindings, and decides a queued school tool call after a restart.
- `stores.test.ts` covers the store paths the journeys do not reach: conflicts, refused rows,
  seeding, chunked objects and approval transitions.
- `lti.test.ts` registers a synthetic LMS by invitation, trusts and approves it, links a student
  and launches as her across a restart, and refuses a replayed launch, a launch signed by another
  key, one without the state cookie and one with the wrong nonce. It also keeps the tool keys and a
  rotation across restarts. The test object's `platformFetch` is the synthetic LMS.

## Workshop capability policy

`DistrictWorkshopCapabilityPolicy` is the backend-only `WORKSHOP_CAPABILITY_POLICY` service target
(SCHO-299, stacked on SCHO-292). It resolves current principal status and scoped roles from district
stores and applies ABAC to exact deployment grants. Without `DISTRICT_CONFIG.workshopPolicy` it
denies every request. No binding is enabled by this change. See
[security boundaries and integration wiring](../../docs/educateos/security/district-workshop-capability-policy.md)
before binding it; a binding holder is trusted to assert the Workshop user ID.


## Workshop principal sign-in

`DistrictPrincipalResolver.resolveAccessSignIn` is a service-only capability for the school
Workshop backend. It delegates through the existing district object and `startDistrict`, loading
the persisted Directory on every login. Only a configured Access issuer and an existing active
person's district-scoped issuer/subject link can resolve. Its response carries only an outcome,
principal ID and initial display name. Configuration/storage failures refuse login without returning
directory diagnostics. Bind this capability only to the trusted backend that verifies Access JWTs;
it accepts verified claims, not browser-supplied claims or tokens.

Build a school release with `node scripts/release/build-release.ts --out release-out --profile school`.
The school manifest binds the backend's `PRINCIPAL_RESOLVER` to this entrypoint and sets
`REQUIRE_PRINCIPAL_RESOLVER=true`. Installation must include the district service: the installer's
existing Worker-name resolution rejects an absent target. Generic releases retain upstream behavior.
The school production config generator emits the same binding when the instance owns a district.
Missing binding, issuer or audience in required mode refuses backend requests; no password, email,
gatekeeper or session-token fallback is enabled.

No new storage migration is needed: existing DO tables and district ownership checks are reused.
This entrypoint never writes identity links, matches email, creates migration candidates, or adopts
email-keyed Workshop data. Email adoption requires the existing explicit administrator-approved link
and separately verified data transfer before enabling this school profile. Existing email-keyed data
is not moved by this change. A Clever-configured district refuses Workshop login because the current
Workshop resolver seam carries no verified Clever claims; extending that seam requires separate work.
Fresh login lookup revokes future logins, not RPC capabilities already issued to an open session.

Integration handoff: apply after `feat/edu-identity-session-hardening-20261030` (GitHub PR #11).
The policy-adapter track also touches `src/worker.ts`; retain both named entrypoints when integrating.
This change only adds the principal entrypoint and its imports there. Integration captain must
recheck the combined school configuration, adoption prerequisites and live-session revocation before
claiming school login ready. No deployment or secret changes are part of this draft publication.
