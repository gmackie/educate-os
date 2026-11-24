# District Workshop mint policy (SCHO-299)

Stacked on SCHO-292 / GitHub PR #14. `DistrictWorkshopCapabilityPolicy` is a named service
entrypoint of `@educateos/district-worker`, implementing the shared Workshop capability-policy
contract. Nothing enables it automatically. Without `DISTRICT_CONFIG.workshopPolicy`, this
entrypoint denies every mint. The Workshop kernel still preserves upstream behavior when no
policy binding exists at all; integration must configure both sides.

## Trust and authority

Only bind this entrypoint to the Workshop backend as `WORKSHOP_CAPABILITY_POLICY`. Holding the
binding permits asserting a Workshop user ID. The service accepts only `principal:<PrincipalId>`;
it does not authenticate an arbitrary caller's assertion of another principal. Workshop must build
that ID from its persisted authenticated user, using the principal resolver. Never expose this
binding, the district object's namespace, or a forwarding RPC route to gadgets, browsers, generic
MCP tools, external Workers or other untrusted code. Public fetch exposes no policy method.
Direct RPC callers cannot supply roles or district scope, but a compromised holder of this binding
could impersonate any active principal; Workers service binding isolation is part of this boundary.

Each call loads the live district directory, checks the principal's district, kind and active status,
and invokes the existing audited ABAC engine. That engine resolves current roles, dated assignments,
active enrollments and scope existence from district stores. No decisions are cached. Revocation
stops subsequent checked mints, including after object restart. With the Workshop's SCHO-309
revocation, a principal who stops being active, or whom this adapter stops allowing `gadget.execute`
or `agent.execute`, also loses what they already hold: the Workshop rechecks every 60 s and restarts
the objects hosting it ([live capability revocation](live-capability-revocation.md)).
`DistrictPrincipalResolver.principalStanding` answers that recheck from the live directory.
Deployment grant changes require updating DISTRICT_CONFIG and deploying/restarting the district
Worker. Role/status revocation needs no deploy.

## Explicit grant configuration

`workshopPolicy` is a strict optional object in DISTRICT_CONFIG. Example (IDs are illustrative):

```json
{
  "personalCreation": true,
  "personalBlueprints": ["approved-notebook"],
  "classBlueprints": [{"blueprintId": "english-authoring", "offeringId": "off_nf-eng9-fall-p3"}],
  "models": [{"provider": "cloudflare", "modelId": "approved-model"}],
  "personalConnectors": ["educateos"],
  "connectors": [{
    "vendorId": "educateos", "accountId": 7,
    "resourceUrlPatterns": ["school://approved"], "resources": ["SchoolTools"]
  }, {"vendorId": "google", "access": "all"}],
  "workspaceActions": [{
    "kind": "staff",
    "actions": ["workspace.create.query", "workshop.authoring.query", "gadget.create",
                "gadget.execute", "agent.execute", "workspace.share", "blueprint.publish",
                "blueprint.import"]
  }]
}
```

- Workspace actions (SCHO-309): `gadget.execute`, `agent.execute`, `gadget.create`, `workspace.share`,
  `blueprint.publish`, `blueprint.import` and the two advisory queries are granted by active principal
  kind only, since the district has no record of Workshop workspaces; ownership and collaborator
  roles remain the Workshop's to check. Absent or empty `workspaceActions` denies all of them, so
  every Gadget, agent turn, share and publication is refused. Granting `student` lets active
  students run Gadgets and agents in workspaces shared with them; do so only with that intent.

- Personal creation: active students/staff create their own personal workspace through
  `personal.owner` ABAC. Source blueprints must match `personalBlueprints` exactly; bare creation
  requires `personalCreation` too. Other principals, unknown blueprints and arbitrary role fields deny.
- Class authoring: exact blueprint mapping identifies a server-configured offering, never a scope
  parsed from the workspace ID. Active staff must pass `create` on an unowned teacher-only
  course-workspace in that offering, in an active term. ABAC recognizes scoped teachers/co-teachers
  and course administrators. Duplicate mappings or personal/class ambiguity deny. This authorizes
  the mint only; it does not associate the new Workshop workspace with a district course record.
- Configuration: exact provider/model pair, or a vendor/account and pattern/resource grant,
  followed by `update` on the district through `admin.district.directory`. School administrators,
  teachers and students have no district configuration authority. No credentials cross this service.
- Connector accounts match exactly, including absence: a grant without accountId is for initial
  connection only. Resource URL patterns must equal the entire approved set (omission is not a safe subset); the adapter
  does not interpret wildcard patterns or URLs. Configuration authors must understand any broad
  pattern they approve. Resource names are opaque exact identifiers; URL/role/prefix manipulation
  grants nothing. Do not configure generic external MCP vendors here without a separate audited
  server-owned endpoint and capability design. An account bound to an unapproved endpoint must
  never be added just because it has an approved-looking resource name.
- Personal connectors (`"personalConnectors": ["educateos"]`): any active staff member or
  student may connect their own account of a listed connector, naming no resource patterns. This
  is what lets the Workshop give everyone their School account by default (the EducateOS
  connector's README, "How a person gets an account"). It is safe only for a connector whose every
  account acts as the person who holds it, with their own district access: the School account is
  bound to the principal the district resolved from that person's own sign-in, and every call is
  decided by the district's policy as that principal. Patterns, resources and other connectors are
  not covered. Never list a connector whose account reaches anything beyond its holder's own access.
- Vendor-wide connector grants (`{"vendorId": "...", "access": "all"}`) approve the connector
  itself: any account, pattern set and resource it reaches, since accounts and resources are minted
  at runtime and cannot be listed ahead of time. The vendor ID still matches exactly, an exact grant
  for the same account takes precedence, and district-admin authority is still required. Use it
  only for connectors the deployment itself installs (its `gatekeepers`), never a generic MCP vendor.

- Teacher connector grants (`teacherConnectors`, SCHO-393) are the one exception to
  district-admin-only connecting. Each grant names a vendor and the resource types a teacher may
  use for themself: `[{"vendorId": "google", "resourceUrlPatterns":
  ["https://classroom.googleapis.com/courses/:courseId"]}]`. A principal qualifies only while
  active, of kind `staff`, and holding a `teacher` or `co-teacher` role assignment in force.
  - A teacher's `gatekeeper.connect` must name a non-empty subset of one grant's patterns. An
    omitted list (meaning everything) or any extra type, Drive included, is refused. A reconnect
    names the account's own granted types, so a teacher can renew an expired Classroom connection.
    An account that records no granted types names none, and is refused for teachers.
  - A teacher's `resource.acquire` must equal a granted pattern or match it as a `URLPattern`.
    This is the only place the adapter interprets a pattern, so list only types whose gatekeeper
    itself confines them to the teacher's own teaching. Google's Classroom Course is one: it
    reaches only a course the connected account teaches, and only work created through that
    connection. The PlayTrek connector's one type is another (#491): `{"vendorId": "playtrek",
    "resourceUrlPatterns": ["https://playtrek.ai/mcp"]}`. Its endpoint is deployment
    configuration, it refuses every other URL, and each account is the teacher's own PlayTrek
    account. It is the audited server-owned endpoint the warning about generic MCP vendors above
    asks for; `mcp` itself, whose pattern is `https://*`, must never be granted this way.
  - Everything else, including students and school administrators who teach nothing, falls
    through to the district-administration rules above. Absent or empty, nothing changes.

### Northfield student demo

The hosted demo keeps `capabilityPolicyBinding: true` and `REQUIRE_WORKSHOP_CAPABILITY_POLICY=true`.
Its deployment-owned `DISTRICT_CONFIG.workshopPolicy.workspaceActions` retains the staff grant and
explicitly adds this student grant (SCHO-309):

```json
{
  "kind": "student",
  "actions": ["workspace.create.query", "workshop.authoring.query", "gadget.create",
              "gadget.execute", "agent.execute"]
}
```

This lets active demo students author and execute in their own or otherwise admitted workspaces.
It grants no workspace sharing, blueprint import/publication, model configuration, connector account
or resource minting powers. Workshop ownership and sharing checks, School tools data-observation
checks and live principal revocation still apply. A denied shared school-data workspace must not be
used as a reason to disable the policy. Student-owned synthetic gadgets provide the production
execution smoke without exposing staff school records. Verify actual student gadget execution,
staff execution and the retained negative boundaries after syncing the district secret; do not
reuse the earlier staff-only student-refusal suite as proof of this changed configuration.

Unknown actions and malformed inputs deny (or generated RPC validation rejects them). Store/engine
failures reject the call and the Workshop kernel fails closed. Denials contain no district records.

## Integration captain: manifest wiring

The release school profile (`scripts/release/school-profile.ts`) binds `WORKSHOP_CAPABILITY_POLICY`
to `$WORKER_NAME(educateos-district-worker)`'s `DistrictWorkshopCapabilityPolicy`. The hosted
production instance binds it through `capabilityPolicyBinding: true` in
`scripts/production/schoolos-gmac-io.ts` (SCHO-309), which also sets
`REQUIRE_WORKSHOP_CAPABILITY_POLICY` and requires `principalBinding: "resolver"`; regenerate
`wrangler.production.jsonc` with `pnpm production:configs`. Deploy the district entrypoint (with
`principalStanding`) and its `workshopPolicy` before the backend binding. Keep the adapter
inaccessible to frontend/auth/public routes.

This PR supplies an adapter only; it does not complete the Workshop sandbox security perimeter.
All remaining choke points in [the kernel policy slice](workshop-capability-policy.md) still apply:
publication/import, sharing, execution, ambient/selection/configurator/account paths and already
minted capabilities. Resource mint descriptors carry no trusted class/workspace context: student
and teacher connector/model mints therefore remain denied, even when a class tool might otherwise
be educationally appropriate. AI call governance remains a separate per-call control.
