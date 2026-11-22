# EducateOS gatekeeper

`gatekeeper-educateos` (package `@educateos/gatekeeper`, roadmap A02b, SCHO-57) gives a Workshop
agent the district's school tools. A person gets their school account by default where the Workshop
signs people in as district principals, and connects it once elsewhere (see "How a person gets an
account"). Their agents then get a `SCHOOL` binding (`SchoolToolsSession` in `src/types.d.ts`) with two methods: `listTools()`
and `callTool(name, args)`. Every call acts as the district principal the account was verified
as, and is decided by the same `@educateos/policy` engine and `SchoolToolRunner` as the district's
HTTP routes.

## The rules it keeps

- **The subject comes from the account, never from tool input.** When the account is connected,
  the district verifies who followed the connect link and stores that principal on the account. A
  session reads it from there on every call. Tool arguments only select records. The runner
  rejects unknown fields, so a `principalId`, role or district in the arguments fails validation.
- **`readOnlyHint` is ignored.** The runner authorizes each tool by its declared `action` alone.
  The agent's tool listing omits annotations altogether, so the hint cannot mislead the agent
  either.
- **Reads are observations.** A call that returns data is recorded with `authorizeObservation`
  before the data reaches the agent. If the Workshop refuses the record, the agent gets nothing.
- **Writes wait for a person, and the agent cannot approve them.** The district runs agent calls
  with `confirmWrites`, so every call whose action is not a read is queued in the district's
  approval queue (SCHO-55, `@educateos/policy`). It is not run. The gatekeeper submits the queued
  change to the Workshop's approval queue (`delivery: "await-decision"`), and no action kind is
  auto-approvable. Only a person's approval in the Workshop reaches `applyAction`. That forwards
  the decision to the district as the account principal's own decision on the `http` channel. No
  tool or agent channel can approve anything. The person reviews the record, version and digest
  the district pinned the change to (SCHO-175), and the approval sends that digest back, so the
  district runs only the change the person reviewed. For an official grade the policy still requires a
  teacher of the offering (`grade.official.teacher-direct`). A co-teacher's approval therefore
  fails, and the change keeps waiting in EducateOS for the teacher. Rejecting a change in the
  Workshop declines it in the district with a reason.
- **Cross-district calls are denied.** The district service refuses any subject or decider from
  another district before anything is decided. A connect link followed by another district's
  principal is refused. Records in another district are denied by the engine's cross-district
  precheck and answered as `not-found`.
- **Workspaces that read school records are not shared.** `addObserver` always throws (observer
  strategy A). A read reveals what the account's principal may see. The gatekeeper has no way to
  show that a collaborator is entitled to the same student records.

## How a person gets an account

A school account must act as one district principal, and the only trustworthy source of that
principal is the district itself. The Workshop's own user identity is not enough where it is keyed by
email address, because ADR-0003 rules email out as an identity. So there are two ways in, and both
end with the district naming the principal.

### By default, where the Workshop signs people in as principals

On a school deployment the Workshop binds the district's principal resolver (`PRINCIPAL_RESOLVER`),
so each user *is* a district principal, resolved from their own Access sign-in. There the vendor
declares `autoProvisionsAccount` with `accountOwner: "principal"`, and every person gets their
School account with nothing to connect:

1. The Workshop asks the district's resolver for a single-use **owner ticket** for the user's
   principal, read from the user's own storage (`PrincipalResolver.issueAccountOwnerTicket`). The
   district refuses unless that person is active now.
2. It passes the ticket, opaque to it, to `GatekeeperVendor.createAccount(ownerTicket)`.
3. The gatekeeper redeems it through its own `EDUCATEOS_DISTRICT` binding
   (`SchoolToolService.redeemAccountOwnerTicket`). The district consumes it, checks it was issued
   for this connector and is under two minutes old, checks the person is still active, and names
   the principal. The new account is bound to that principal (`EducateOsAccountObject.bindOwner`).

Nothing a person, page or agent sends names the principal: the resolver issues tickets only to the
Workshop backend, for the principal that backend signed in, and only the gatekeeper's district
binding can redeem them. A ticket the district does not recognize creates no account. The
district's tickets are covered by the district Worker's `account-owner.test.ts`.

Whether everyone gets the account is the deployment administrator's choice, as for any
auto-provisioned connector (`/admin` → Gatekeepers): **Enabled** gives it to every user and keeps it
in every chat, **Optional** (the default) offers it in onboarding, switched on, and on the
Connectors page. Under a capability policy the district must also allow it, with
`workshopPolicy.personalConnectors: ["educateos"]` (see
`docs/educateos/security/district-workshop-capability-policy.md`).

### By connecting, everywhere else

Where no principal resolver is bound, the Workshop treats the connector as an ordinary one and
offers its connect flow:

1. `connectAccount` creates a `EducateOsAccountObject` with a single-use nonce. It returns
   `<BASE_URL>/connect/<account>/<nonce>`.
2. Opening the link shows a confirmation page and changes nothing. Submitting it sends the
   browser's own request to the district's `authenticate`, which reads the district sign-in (its
   Access token or session). If that browser is not signed in to this district, the link is
   refused and stays usable.
3. The account stores the verified principal and hands itself to the Workshop's callback. The
   Workshop activates it only once the connect handoff returns over the initiating user's own
   session (`docs/connect-handoff.md`). A link sent to someone else therefore cannot bind their
   principal to the sender's Workshop account.

Revoking the account deletes the principal. From then on, every session of that account fails
before it calls the district.

## The district binding

The gatekeeper reaches the district through `EDUCATEOS_DISTRICT`, a service binding whose target
implements `SchoolToolService` (`src/district.ts`). The district deployment injects it. It is not
in `cloudflare.config.ts`, so a release that has no district still installs the gatekeeper, and
the gatekeeper then refuses every call. `createSchoolToolService` builds the service in process
over a `SchoolToolRunner`. That is what a district Worker exposes, and what the tests and the
pilot gate compose. Only the gatekeeper holds the binding, and it passes only subjects read from a
connected account. That is the trust the binding carries.

## School pages (SCHO-218)

The account provides the **School app** (`providesUi: { title: "School", nav: true }`): the
district's own screens (the admin console, Teacher Studio and the Learning Home) at
`/gatekeepers/educateos`, so a person uses their district from their Workshop.

- **The frame.** `app/` is one single-file React app built by `build-app.ts` into the gitignored
  `src/generated/app.txt`, which `startAppUi` returns. It mounts the three UIs' own packages, which
  are embeddable for this (no routes in the frame's own address, the host's theme, the district's
  origin for links). Its place is the Workshop URL's `?path=`: `/admin/…` and `/teach/…` are those
  screens' hash routes, `/learn/…` the Learning Home's paths (`app/places.ts`). A link click never
  navigates the frame; it moves the screen's route or the place (`linkAction`).
- **The district.** Every API call the screens make goes to the account's `SchoolAppApi` over the
  host's RPC session (the frame has no network), and from there to
  `SchoolToolService.serveAs(principal, request)`, which serves the district's `/api` surface
  (`DistrictApp.serveAs`) as the account's principal rather than as whoever the request's
  credential proves. Only `/api/…` paths are forwarded, and the principal is read from the account
  on each request, so revoking the account stops an open page.
- **The sidebar.** `getAppNav` reads the person's own view of the district through the same path
  and lists Administration and each school for a district administrator, Teacher Studio and each
  class they teach, the Learning Home and each class for a student, and the family view and each
  child for a guardian (`src/app-nav.ts`). A list the district refuses drops its entries, not the
  section.
- **Links that leave.** `DISTRICT_URL` (set by the production config from the district's hostname)
  is the origin a calendar feed link names.

Serving as a principal is safe because of who can reach it, and on which channel:

- **Only the person's own session reaches it.** The School app is started by `startAppUi` on the
  account, which the Workshop calls only for the account's owner, from their own browser session,
  as it does for the Context Library's management UI. The `EDUCATEOS_DISTRICT` binding is the
  gatekeeper's alone. The principal is the one stored on the
  account at connect time, which the district verified from that person's own sign-in. No page
  request names a principal, and the account never asks the request who it is.
- **Agents and gadgets never reach it.** The `SCHOOL` binding an agent or gadget holds is a
  `SchoolToolsSession`: `listTools` and `callTool` only. Nothing in the session, the facet or the
  account's agent-facing surface forwards a request to `serveAs`, so code in a workspace cannot
  drive a page.
- **Agent calls keep `confirmWrites`.** `callTool` stays on the `agent` channel with every write
  queued for a person, exactly as above. `serveAs` is on the `http` channel, the channel of the
  district's own screens, because what it carries is the person acting for themselves: the same
  routes, schemas, surfaces and policy rules as their own sign-in to the district, no more.
- **The district still decides.** It reads the principal from its directory on every request. One
  of another district (refused by the service and the application both), one it does not know, or
  one no longer `active` is `unauthenticated`; each surface still answers only its principal kinds;
  and the onboarding route, which answers a sign-in that is nobody's principal yet, is refused.

## Release

The gatekeeper takes no OAuth credentials, so `scripts/release/manifest-lib.ts` lists it in
`NO_DEFAULT_CRED_INPUTS`. Without that entry, the deploy wizard would ask for a `CLIENT_ID` and
`CLIENT_SECRET`. It needs no `deploy-inputs.json`. It is also in `SINGLETON`, because a second
install would be byte-identical. It is installable, but it is not preinstalled: it does nothing
until a district deployment binds `EDUCATEOS_DISTRICT`.

## Layout and tests

- `src/session.ts` and `src/district.ts` import nothing Workers-only, so they run in Node and the
  pilot gate compiles them (ADR-0009). `src/worker.ts` contains the entrypoints, the connect flow
  and the workspace facet. `src/describe.ts` builds the text people see.
- `__tests__/session.test.ts` (Node) covers the session and the district service over Northfield:
  the subject cannot change, `readOnlyHint` is ignored, writes queue for a person, and
  cross-district calls, school pages included, are denied. `DistrictApp.serveAs` itself is
  covered by the district application's `serve-as.test.ts` and over a real binding by the district
  Worker's suite.
- `__tests__/workerd/` runs the Worker itself: the connect flow, accounts created from owner
  tickets (once, only for this connector, only as the ticket's person), and the facet installed through
  `ctx.facets` as the overseer installs it. The district sits behind a real `EDUCATEOS_DISTRICT`
  service binding.
- The pilot gate's `s14.tool-identity/mcp-surface` check drives the session over the district
  app's engine.
