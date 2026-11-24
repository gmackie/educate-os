# EducateOS AI call guard

`educateos-ai-guard` is the Worker that implements the Workshop's optional `AI_CALL_GUARD` seam
(`@gadgets/workshop-shared/ai-call-guard`) for EducateOS, as [ADR-0007] describes. The backend binds
its `EducateOsAiCallGuard` entrypoint as `AI_CALL_GUARD` and asks it before and after every model
call. The guard does three things:

1. It holds the call's maximum cost against the principal's generative funding on the district
   ledger, and settles it with the actual usage once the call ends.
2. It sends each new message's text to [Hall Monitor] and applies the decision.
3. When the profile requires output moderation, it has the Workshop hold each model response and
   screens it with Hall Monitor (`interaction.output`) before any of it is shown.
4. It pays for each Hall Monitor check from the protected safety pool, never from a student's
   allowance.

The ADR names this package `@educateos/hall-monitor`. It ships as `@educateos/ai-guard` because it is
a deployable Worker and does more than call Hall Monitor.

The ledger is `DistrictAiLedger`, a SQLite Durable Object holding an `AiLedger` over
`@educateos/ai-governance/durable-object-store` (SCHO-73). There is one object per district, named
by its district ID, and the guard reaches it through `ctx.exports`.

The district Worker reads the ledger back through the `EducateOsAiUsage` entrypoint, bound to it
as `AI_GUARD_USAGE` (`GuardLedgerReader` in `@educateos/district-app`). Every answer names the
configured district ID, and the district uses it only when that ID is its own. All are
content-free. No other Worker binds the entrypoint.

| Method | What it returns | Where the administrator sees it |
|---|---|---|
| `usageReport()` | `AiLedger.report` | added to `GET /api/admin/ai/usage` |
| `costSummary()` | this month's `AiLedger.costSummary` | added to `/api/admin/ai/cost-summary` |
| `fundingPools()` | `poolStatuses` of `AI_GUARD_CONFIG.fundingPools` this month: allocation, charged, held, remaining | `guard` in `GET /api/admin/ai/funding` |
| `projection()` | `AiLedger.projection` of the same pools | `guard` in `/api/admin/ai/projection` |
| `refusals()` | this month's refusal counters (`AiRefusalReport`) | `refusals` in `/api/admin/ai/usage` |

The guard's pools are shown beside the district's (`DISTRICT_CONFIG.fundingPools`), never merged
into them: they are other pools, and `POST /api/admin/ai/funding` cannot change them. They carry no
safety-reserve recommendation, which needs the directory; the district's report has that. Funding
and projection are left out at the turn of a month while the two Workers disagree on the month.

**Refusal counters.** Each call `beforeModelCall` denies, and each response `screenModelOutput`
withholds (as `output_<reason>`), and each tool result it withholds from an educator's call
(`tool_result_injection` or `tool_result_withheld`, so an administrator learns of it without relying
on the model to say so), is counted on the ledger object by month, machine reason code and
principal (none for a caller the guard could not resolve, such as an unlinked user or an agent).
The counters are a separate table, `educateos_ai_guard_refusals`, one row per
(month, reason, principal) incremented by a single upsert; it is created on first use, so the SQLite
class needs no new migration tag. Nothing else is stored: no call ID, Workshop user ID, model,
message or time. The reason must match `RefusalReason` (lower-case words and underscores), so no
text can be recorded as one. Counting happens after the decision, in `waitUntil`, and a failure to
count is logged (`ai_guard.refusal.unrecorded`, the error's name only) and changes nothing the
user sees.

## Release and configuration

The release manifest has a `service` kind for this Worker (see `SERVICE_PACKAGES` in
`scripts/release/manifest-lib.ts`). A service is installable once. Its entry carries
`backendBinding: { name: "AI_CALL_GUARD", entrypoint: "EducateOsAiCallGuard" }`, which tells the
deploy service (and the EducateOS district installer) how to bind it to the backend. Its wizard
inputs (`deploy-inputs.json`) are listed below; none of them is OAuth:

| Input | Kind | What it is |
|---|---|---|
| `AI_GUARD_CONFIG` | var | The guard's configuration as JSON (the `GuardConfig` schema in `src/config.ts`). |
| `HALL_MONITOR_URL` | var | The Hall Monitor origin, reached over HTTPS. |
| `HALL_MONITOR_ISSUER` | var | The `iss` claim of service tokens. Hall Monitor must trust it. |
| `HALL_MONITOR_SIGNING_KEY` | secret | A private Ed25519 or P-256 JWK used to sign service tokens. |

A district that runs Hall Monitor in its own account can instead add a `HALL_MONITOR` service
binding, which the guard prefers. The config can't declare that binding, because its target is
not a Worker in this release. `HALL_MONITOR_AUDIENCE` defaults to `hall-monitor`.

A deployment that lets the guard read its AI Gateway's logs sets `AI_GATEWAY_ACCOUNT_ID`,
`AI_GATEWAY_ID` (vars) and `AI_GATEWAY_LOGS_TOKEN` (a secret API token with AI Gateway read
permission). They are optional, so they are not wizard inputs; without all three, settlements are
estimated and nightly reconciliation only records snapshots.

The Worker has one Cron Trigger, `17 3 * * *` (nightly, UTC), declared in `cloudflare.config.ts`.
The release manifest carries it as the entry's `crons`.

`AI_GUARD_CONFIG` holds:

- the district's funding pools (one of them the safety pool), model catalog and policy floor
  (`policy`, below);
- the district's directory snapshot, only when no district app is bound as `EDUCATEOS_DISTRICT`.
  With the binding, both the context resolver and the ledger read the district's own directory,
  the ledger's with every principal's display name and email stripped (`ledgerDirectory`). The
  resolver looks a call up by its Workshop user (`guardSubject`), and a screened response by the
  principal and workspace its reservation records (`admittedSubject`);
- a rate table for each model;
- the moderation model, the most one check may cost, and the Hall Monitor tenant and cost center;
- guard profiles: a Hall Monitor policy profile revision, whether input is moderated, a
  `failureMode`, and `outputModeration` (`required`, `optional` or `off`, default `off`, mirroring
  the Hall Monitor profile), one for each audience class (`student-k5`, `student-6-8`, `student-9-12`,
  `educator`). A profile students are moderated under (each `student-*` class, or one a static
  binding gives a student) must moderate input and set `outputModeration: "required"`, or the
  config is refused and every call denied (SCHO-307);
- when no district app is bound, the district's workspaces and its administrator-confirmed
  Workshop user links (see below);
- `contextSource`, `district` by default. `static` reads hand-written `principals` bindings
  instead, and is for tests and local development only.

**`policy` applies at every scope, caps included.** The guard's ledger takes every scope's
effective policy from `AI_GUARD_CONFIG.policy` (`ConfiguredGovernanceSource.effectivePolicy` in
`src/ledger-object.ts`). It does not read the district config's policy. So raising a district's
`aiMonthlyCapCentsPerPrincipal` in district config has no effect on what the guard admits: a
principal is still refused (`budget`) at the guard's cap. To raise a district's cap, also raise
`policy.aiMonthlyCapCentsPerPrincipal` in the guard's `AI_GUARD_CONFIG` secret and redeploy the
guard. Change the other `policy` settings the same way.

It is validated strictly, and an invalid config makes every call fail closed. Workers vars are
limited in size, so a whole directory snapshot only fits a small district; a deployment that
runs the district app should bind it instead (follow-ups).

## Who a call is for (SCHO-132)

The kernel names only its own authenticated user (`AiCallDescriptor.initiator`). The guard asks
the district who that is, through the district app's guard read model (`GuardDirectory`, the
`@educateos/district-app/guard-directory` entry). It is reached by the `EDUCATEOS_DISTRICT` service
binding when the deployment adds one, an entrypoint given to the guard alone and never on the
`/api` surface; otherwise the same read model runs in the guard over the configured directory,
workspaces and links.

- **Principal.** A Workshop user reaches a principal only through a `WorkshopUserLink` a district
  administrator confirmed (`confirmWorkshopUserLink` in `@educateos/identity`). The key is matched
  exactly and never against a principal's email, a Workshop user with two links resolves to no
  one, and another district's links are ignored. Service principals are never Workshop users.
- **Workspace.** A gadget whose Workshop storage handle names a course workspace bills that
  course; any other gadget is the owner's personal workspace. A gadget whose workspace belongs to
  someone else is refused.
- **Audience and grade band.** Staff (teachers and administrators alike) are `educator`.
  A student's grade bands come from the course workspace's course, else their active courses,
  else their schools; the youngest decides the profile and the Hall Monitor band (`K-2`/`3-5` →
  `student-k5`, `6-8` → `student-6-8`, `9-12` → `student-9-12`). A student the directory places
  nowhere gets `student-k5`, the strictest, and no band is sent.
- **Refusals.** An unlinked user is denied (`unknown_principal`) with a message asking them to
  have an administrator link their account. An `agent` initiator names a model, not a person, and
  is refused (`agent_initiator`). An answer for another district's principal is refused, and a
  directory that fails or answers something malformed denies the call (`context_unavailable`)
  before anything is held. Nothing in a call's content, or anything a browser sends, says what
  role or grade a user has.

## Declared grade bands (SCHO-325)

A gadget built for older students (the bundled 9-12 Research & Essay Coach, say) would be
over-blocked at K-2. So a blueprint's AI model binding may declare an `audience`, which the guard
reads as a student grade band (`K-2`, `3-5`, `6-8` or `9-12`). The kernel copies it onto each binding
instantiated from the blueprint when the binding is created and passes it with every call
(`AiCallDescriptor.audience`) and output check (`AiCallModelOutput.audience`). Gadget code cannot
set or change it: it lives in the binding's props, not in the gadget's files or its calls.

A gadget's call is moderated at the younger of the declared band and the initiator's own band
(`gadgetGradeBand` in `src/context.ts`), under that band's profile (`K-2`/`3-5` → `student-k5`,
`6-8` → `student-6-8`, `9-12` → `student-9-12`):

| Initiator | No declaration, or not a student band | Declares band B |
|---|---|---|
| Student in band S | K-2 | the younger of B and S |
| Student in no known band | K-2 | K-2 |
| Staff (educator) | K-2 | B |

Why no declaration can loosen screening below what the rules require:

- **A student is never screened at a band older than their own.** The youngest of the two always
  wins, and a student the directory places nowhere counts as K-2, as `audienceOf` does.
- **A gadget is never screened as an educator's.** `adult`, `educator`, a typo or anything else
  that is not one of the four student bands counts as no declaration, which is K-2.
- **Every band is a student profile.** Each `student-*` profile must moderate input and require
  output screening, in any context source (the config is refused otherwise), and a gadget's call
  fails closed when Hall Monitor is down, whatever the profile's `failureMode`.
- **Output is screened at the admitted band.** An output check that does not name the band again
  (an older Workshop) is screened at K-2.

The one thing a declaration can do is make a member of staff's gadget less strict than K-2, which
the owner decided on 2 November 2026: a teacher using or testing a 9-12 tutor is screened as a 9-12
student would be. The residual risk is a younger student typing into a member of staff's gadget
declared for an older band. A binding's declaration is whatever the blueprint's author chose (or,
for a binding made directly, its creator), so who may share which gadget with whom is the
district's sharing policy, not the guard's. A course workspace's own band is not consulted for
staff (the directory gives staff no bands); bounding a staff gadget by the course it belongs to is a
follow-up.

### The K-5 profile

The guard's `student-k5` is its own profile entry, but Hall Monitor v0.3.0 has no K-5 policy profile
(its built-ins are `educator`, `student-6-8`, `student-9-12` and `published-content`), and its
per-tenant overlays can only tighten a built-in profile under the same ID. So K-5 pins the strictest
student profile there is, `student-6-8@builtin-1`, with `answerAssistance: "scaffolded"`. It differs
from 6-8 in the grade band it sends (`K-2` or `3-5`), which Hall Monitor's readability evaluator and
Clef prompt read. Thresholds of its own need an upstream Hall Monitor profile (`student-k-5`, say);
until then a tenant overlay on `student-6-8` would tighten 6-8 too.

## First Hall Monitor pilot (SCHO-264)

EducateOS is the first selected pilot integration (owner decision, 29 October 2026). The existing
guard now supports an **opt-in** `moderation.governance` object in `AI_GUARD_CONFIG`. No shipped
config enables it. The configured district resolver remains the identity authority; static
principal bindings are refused in this mode. This slice does not enable discussion screening,
enroll an institution, or add a safety-event/case store.

The object contains `institutionId`, `policyRevision`, separate `purposes.input` and
`purposes.output`, `maxEligibilityAgeSeconds` (1–3600, no default), and an `eligibility` array.
Each entry names a district-local `principalId`, `dataClass`, explicit `ageEligibility`, an opaque
`eligibilityRef`, original `issuedAt`, `expiresAt` (Unix seconds), and `revoked`. An entry must be
unique per principal. These are bounded operator-installed source records for the pilot, not a
consent UI or a live approval registry. Their provenance and update/revocation process must be
approved before actual use; install a new configuration to withdraw a record. A running call
uses its configuration snapshot, bounded by record expiry/freshness; this provides no immediate
cross-isolate revocation guarantee. A future live registry must address that separately.

The guard resolves the authenticated Workshop user through district links, then matches that
principal's entry. It never infers age from grade or accepts eligibility from message content or
RPC arguments. Unknown, ineligible, future, stale, expired, revoked, cross-district or
audience-inconsistent records fail closed before transfer. Staff requires adult eligibility;
student records must be explicit; synthetic data requires synthetic eligibility. A source
record says nothing about provider age permission on its own: Hall Monitor independently checks
its own enrolled policy, agreement, approvals and route evidence before each provider call.

The adapter signs a request-bound `hm_governance` JWT extension, without principal identity or
DOB, using the existing Ed25519/P-256 signer. It binds institution, request, product, surface,
input/output purpose, class, eligibility reference and policy revision. Its expiry never exceeds
the JWT or source record; its original eligibility check time is preserved on retries. Every
attempt gets a fresh JWT/jti and a fresh eligibility check. One JWT cannot authorize a batch,
so the governed adapter refuses `evaluateBatch`. Governance stays out of evaluation DTOs.

Governed evaluations use `POST /v1/evaluations:governed` with the pinned 0.3.0 SDK's unchanged
DTOs. A small transport adapter rewrites only single-evaluation requests. Older receivers return
404 and the guard refuses the call; it never retries on the legacy route. The receiver requires
signed context and tenant enrollment independently of the source configuration.

This mode requires a signing key even on a service binding and screens input even if a legacy
profile skips it. It disables the educator `proceed` fallback on moderation failures and refuses
degraded allow/coach results while preserving deterministic support messages. Required
output screening rechecks eligibility before releasing content. Missing signing, endpoint or
eligibility cannot downgrade a governed call into a legacy ungoverned transfer. Legacy behavior
remains when the governance object is absent. Existing output-profile requirements still apply.

Tests use fictional Northfield principals, throwaway test keys, the real district resolver and
ledger, and a fake Hall Monitor. They verify signatures, exact claim/body binding, concurrency,
retry/expiry, local denials and required-output withholding. They do not prove a deployed receiver
or a cloud privacy posture. Live activation requires compatible pinned Hall Monitor profiles,
matching receiver enrollment/purposes/freshness, authenticated target acceptance, privacy and
provider/age approval, calibration and staffed referral. No trust material is installed here.

Hall Monitor's evaluated-volume denominator includes every unique committed evaluation across
all four evaluation kinds, including degraded results. A chunk's input and output checks are
separate evaluations; replays and failures before commit add no new unit. It is not a count of
students, model calls or source submissions. Missing telemetry remains unavailable, never zero.

## Development and previews

`src/dev-worker.ts` is the guard as `pnpm dev-server --with-ai-guard` (or `EDUCATEOS_DEV_AI_GUARD=1`)
and PR previews run it. It is the production guard and ledger with three stand-ins, and is never
part of a release, whose entry is `src/worker.ts`:

- **Hall Monitor** is the in-process fake in `src/fake-hall-monitor.ts`, which the tests use too.
  It allows everything unless the text carries a marker: `[[block]]`, `[[hold]]`, `[[support]]` or
  `[[coach]]` picks that decision, `[[injection]]` adds a prompt-injection finding to a stopping
  decision, `[[unpriced]]` reports an unpriced attempt, and `[[down]]`
  fails as an unavailable service (a student call then fails closed). So typing
  `[[support]] help` into a chat shows the supportive message.
- **`AI_GUARD_CONFIG`** defaults to `src/dev-config.ts`: the synthetic Northfield district, a
  personal pool and a safety pool, and a flat dev rate ($0.10 in, $0.40 out per million tokens)
  for every model in `SUGGESTED_MODELS`. It is built in code because it is over the var size
  limit. To price another model or try other pools, set `AI_GUARD_CONFIG` in the shell or the
  root `.dev.vars`; the dev server passes it through.
- **Every unbound user** resolves to the config's catch-all `"*"` binding, a moderated student,
  because dev and preview user IDs can't be known in advance. The production resolver never does
  this; it refuses unbound users.

The dev server binds the guard only when asked, so its default stays upstream's. Previews include
it unless `PREVIEW_AI_GUARD=false`: a EducateOS preview should run guarded, as a district does, and
the development entrypoint needs no credentials, secrets or real spend. The guard preview deploys
alongside the gatekeepers and the backend's `AI_CALL_GUARD` is pointed at it.

## Decisions

- **Request IDs.** A generative reservation is keyed by the Workshop's `callId`, which is unique to
  each attempt; the kernel asks guards to settle by it. Hall Monitor check `j` of message `i` is
  `<callId>.m<i>.c<j>`. That ID serves as the safety reservation, the Hall Monitor `requestId` and
  its idempotency key, so a retried evaluation replays instead of billing again.
- **Order.** Generative funds are held first, so a call over budget costs no moderation. Checks
  then run in message order and stop at the first `hold`, `block` or `support`. A denied call has
  its generative hold voided. Moderation spend stays charged, because it was spent.
- **Rates.** `modelRates` is the deployment's rate table, merged with the shared Cloudflare price
  book (`PRICE_BOOK_CLOUDFLARE_2026_10_20`, SCHO-115). A model listed with a price book and rates
  is priced at them, since a contract price wins over a list price. A model listed without rates
  (a Workers AI model, say) is priced from the shared book, and is refused if the book has no
  rate for it.
- **Estimates.** A hold assumes `reserveInputTokens` of prompt at the dearer of the input and
  cache-write rates, plus the call's `maxOutputTokens` at the output rate (a shared-book model is
  held at the book's price for the same tokens). Calls with no output
  cap, such as decision models, use `defaultMaxOutputTokens` instead. The guard sees only new
  messages, never the whole prompt, so the hold is deliberately conservative. Settlement records
  the actual cost even when it is larger than the hold.
- **Unknown models are denied** (`model_unpriced`) rather than estimated. Without a rate there is
  nothing to hold, and the spend would escape every budget.
- **Decisions.**
  - `allow` proceeds.
  - `coach` proceeds with coaching instructions (below).
  - `hold` and `block` deny with a neutral message.
  - `support` denies with the configured supportive message, which points to a trusted adult and
    never scolds.
- **Refusal wording.** Messages are worded for the call's audience. `messages` overrides
  `DEFAULT_GUARD_MESSAGES` (student wording) for everyone; an educator audience instead gets
  `DEFAULT_EDUCATOR_MESSAGES` for the keys it rewords (`support`, `blocked`, `outputWithheld`,
  `aiUnavailable` and the `toolResult*` keys), overridden by `educatorMessages`. A call refused
  before the guard knows who it is for, and every gadget call, gets the student wording. When the
  stopped text is a `toolResult` message (a document or submission the agent read) rather than what
  the person typed, the guard says so (`toolResultWithheld`, or `toolResultSupport` for `support`),
  logs `contentSource: "tool_result"`, and, when Hall Monitor's stopping findings include a
  `prompt-injection` one, uses `toolResultInjection`, which tells an educator the content looks like
  instructions aimed at the AI. The call is denied: the agent's turn stops, and the held content
  never reaches the model. A student's wording never names why. An educator's call can instead
  continue without the content (next).
- **Withheld tool results.** An agent grading several submissions should not stop because one of
  them carries a prompt injection. So for an educator's language-model call, a `hold` or `block` of
  a `toolResult` message does not deny it. The guard answers `proceed` with `withheldToolResults`,
  naming each held tool result's message id and the notice the model reads in its place:
  `TOOL_RESULT_INJECTION_NOTICE` when a stopping finding is `prompt-injection`, else
  `TOOL_RESULT_WITHHELD_NOTICE` (`src/config.ts`). Each notice says the district's AI safety
  screening withheld the result. It directs the model to skip further reads of the same material,
  continue with other results, and refer the teacher to the original for human review. The handoff
  reports the screening outcome and known record details, such as the submission attempt number.
  The model keeps the held material out of chat. Judging student conduct or work quality requires
  independent evidence. For a combined result, the guard cannot attribute the hold to any particular
  item. The notice never carries the held text. The Workshop replaces that message's whole content
  with the notice in this request and in every later request of the chat that replays it. The chat's
  history keeps the original, and the teacher can open it there.
  - The guard supplies `instructionsWhenToolResultsWithheld` on educator calls that support
    withholding. The Workshop adds this guidance to the model's final system message whenever
    the request includes a held result, including on a later step. It directs the teacher to the
    original and keeps the held material out of requests for follow-up. The hold covers the items
    in that result. Each distinct revision the teacher requested outside it receives its own screened
    read, including a later attempt when the request covers both. An unchecked attempt is reported
    as unchecked. Workshops that support only per-result withholding use the notices described above.
  - Screening goes on past a withheld tool result, so the call is still denied, as above, when any
    message the person typed (or a caller's system prompt) is held, or when any check, a tool
    result's included, returns `support`: a possible wellbeing concern stops the turn and says so.
  - Students, and gadget calls (moderated as a student's), are denied as before.
  - A Workshop that predates withholding does not set `AiCallDescriptor.withholdsToolResults`, so
    its educator calls are denied as before too. Decision-model calls never withhold.
  - If Hall Monitor becomes unavailable on a later check and the educator profile proceeds, the
    call proceeds with the held tool results still withheld.
  - Each withheld tool result logs `ai_guard.tool_result.withheld` with `contentSource:
    "tool_result"`, the decision, reason codes and evaluation ID, never the text.
  - Each is also counted on the refusal counters (see "Refusal counters") as
    `tool_result_injection` or `tool_result_withheld`, which the admin's AI usage page shows.
  - The call proceeds, so its generative hold is kept and settled by `afterModelCall` like any
    admitted call. Every check, the held one's included, was spent and stays charged to the safety
    pool.
- **Safety pool exhausted.** The call is denied (`safety_budget_exhausted`) with the "AI isn't
  available, keep working without it" message. Moderation is never skipped to save money.
- **Hall Monitor unavailable.** A student audience fails closed, whatever its profile says. An
  educator follows the profile's `failureMode`, either `fail-closed` or `proceed`, only for an
  unavailable/rate-limited service (or an unconfigured client). Authentication, policy, schema
  and idempotency faults always fail closed, including for educators. A failed check
  may already have been billed, so it is settled as an `unknown` attempt: a liability at the hold,
  never $0.
- **Hall Monitor receipts** reach the ledger unchanged, since both use `UsdNano` strings.
  - Hall Monitor's input count includes cached tokens. It is split with `normalizeTokenUsage`.
  - An attempt with no price stays `unknown`.
  - A priced attempt with no token counts, such as one billed in neurons, is recorded with zero
    tokens and its reported cost.
- **Settlement.** The Workshop reports usage but no cost (SCHO-134). When the guard can read the
  gateway's logs and the call's log (`aiGatewayLogId`) already reports a cost, the attempt is
  `provider_reported` at that cost. Otherwise usage is priced from the merged rate table
  (`estimated`, with the rate's or the shared book's `priceBookId`). The Workshop's token counts
  are used either way, since only they split out the prompt cache. A log lookup that fails or
  times out (3 s) falls back to the estimate. With no usage, or no rate, the attempt is `unknown`.
  A failed or aborted call is voided only when it reports valid, explicit zero usage and no gateway
  log. Missing or invalid usage remains an unknown liability, including on failures and aborts.
  A zero-token failure with a gateway log uses its reported bill when available; otherwise it
  retains an unknown liability until reconciliation. Settlement
  happens exactly once per `callId`: a repeated outcome finds the call already settled, and
  concurrent repeats replay in the ledger.
- **Coaching.** A `coach` decision on a language-model call's input, or, under a profile whose
  `answerAssistance` is `contextual` or `scaffolded`, an `academic_integrity.*` reason code on an
  allowed input, admits the call with `instructions`: `coachingInstructions` from
  `AI_GUARD_CONFIG` (plain text, at most 4,000 characters), or by default guidance to ask for the
  learner's attempt first and give hints rather than final answers for graded work. The Workshop
  appends them to that request alone as a final system message; they are never stored in the chat
  or shown to the learner. `answerAssistance` (`direct`, `contextual` or `scaffolded`, default
  `direct`) mirrors the Hall Monitor profile. The guard knows nothing about whether work is graded
  beyond what Hall Monitor's reason codes say, and it coaches only the request whose new input was
  flagged: later steps of the same agent turn (after tool calls) are not coached.
- **Output screening.** A language-model call whose profile's `outputModeration` is `required` is
  admitted with `screenOutput`, so the Workshop buffers its response and calls
  `screenModelOutput(callId, output)` before showing any of it. `optional` and `off` stream
  unscreened. The output is the response's text, its unredacted reasoning and each tool call it
  makes, as `name(arguments)`, since arguments can carry text into a file or page (SCHO-307). The guard finds the call by its generative reservation, which names the principal
  and workspace (so a principal may be bound to only one Workshop user), and evaluates each
  32,000-character chunk as `interaction.output` under check ID `<callId>.o.c<j>`, funded from the
  safety pool like an input check. `allow` and `coach` release the response; `hold` and `block`
  withhold it with the `outputWithheld` message; `support` withholds it with the supportive one.
  Hall Monitor unavailable, a safety pool that can't fund the check, or a call that isn't awaiting
  release withholds, whatever the profile's `failureMode`. The generative hold is left for
  `afterModelCall`, since the model billed the call either way.
- **Privacy.** Message text goes only to Hall Monitor. It is never logged or stored. Logs carry
  IDs, decisions, Hall Monitor reason codes and error codes only, and a test spies on the console
  to check this. Hall Monitor error messages aren't logged either, only their codes. Once the
  guard knows who a call is for, its entries also carry the labels it was moderated under:
  `audience`, `profileId` (the Hall Monitor profile) and `gradeBand` when there is one.
- **Initiators.** `user` and `gadget` initiators resolve by Workshop user ID; a gadget's calls are
  billed to its owner. An `agent` initiator names a model, not a person, so it is refused.
- **Gadget calls** (SCHO-307, SCHO-325). Whoever a gadget is shown to may be typing into it (a
  student using a teacher's shared gadget, say), and the Workshop cannot tell who. So a `gadget`
  initiator's calls are always moderated as a student's, input and output, failing closed. The
  band is the youngest, `K-2` (the `student-k5` profile), unless the gadget's model binding
  declares one: see [Declared grade bands](#declared-grade-bands-scho-325). A config without the
  band's profile uses `student-k5`'s, and one without that keeps a student owner's own profile and
  refuses anyone else's gadget calls. The Workshop names the initiator and the declared band again
  when it asks for output screening, so the reply is screened for the same reader.
- **Images** (SCHO-307). Hall Monitor screens text only, so a student's message carrying an image
  is denied (`image_unscreened`, with the `imageUnscreened` message) rather than reaching the
  model unread. An educator's image proceeds.
- **Nightly reconciliation** (`src/reconciliation.ts`). The Cron Trigger runs two idempotent
  steps against the district ledger:
  1. With gateway logs readable, up to 200 settled requests whose cost is still unknown, and whose
     attempts all name a log, are looked up. Those whose logs now report a cost are reconciled by
     request ID under `gateway-logs-<day>`. The hold they were charged as a liability is replaced
     by the billed cost through an adjustment entry, and their unknown flag clears; the settlement
     itself is never rewritten. Logs with no cost yet are retried on a later night.
  2. The month of the day just ended gets its cost and allocation snapshot (`costSummary`, with
     the net allocation when `cloudflareAccount` is configured), stored in the ledger object by
     month. It holds pool IDs and amounts only. An unchanged snapshot is not rewritten.

  Re-running a night appends and writes nothing. Importing the provider's or Cloudflare's bill
  is out of scope.

## Out of scope and follow-ups

- Passing an answer key with output checks, for Hall Monitor's answer-leakage evaluator. The
  Workshop knows no answer keys yet.
- Activating district-backed resolution in existing operator-only installations. The district
  Worker exposes `DistrictGuardDirectory`, and its admin API confirms Workshop links. Follow
  [Workshop guard linking](../../docs/educateos/runbooks/workshop-guard-linking.md) to deploy the
  binding and matching policy configuration together; configured snapshots remain supported.
- Importing the provider's and Cloudflare's bills on a schedule, and reading the nightly
  allocation snapshot from the admin console.
- One set of funding pools. The admin console now shows the guard's pools
  (`AI_GUARD_CONFIG.fundingPools`) beside the district's, read-only; editing them in the console
  needs the guard to read its pools from the district instead, which avoids two sources of truth.
- Refusals by day or over several months. The counters are per month and the report reads the
  current one; refusals of the district app's own governor (outside the guard) are not counted.
- Teaching the deploy service to set a worker's `crons`. Until then, the guard's Cron Trigger must
  be added by hand on an installed guard.
- Keeping coaching across an agent turn's later steps, which the guard sees only as tool results.
  That needs per-chat state in the guard, or a Workshop signal for the turn.
- Telling the guard whether work is graded (the descriptor carries no assignment context), so
  `answerAssistance` can apply without Hall Monitor's `academic_integrity.*` codes.
- Moderating attachments. Hall Monitor accepts images only as digests, so students' images are
  refused until it can screen them.
- Teaching the hosted deploy service the `service` kind and its `backendBinding`. The EducateOS
  district installer already does (`services` in the install config, SCHO-131; see
  `docs/educateos/installer-permissions.md`), but the upstream Cloudflare deploy service is external
  to this repo, so a guard it installs must still be bound to the backend by hand.
- Exercising a real Hall Monitor from previews. They run the fake (see below), so preview
  moderation proves the wiring and the ledger, not Hall Monitor's classifiers.

[ADR-0007]: ../../docs/educateos/adr/0007-hall-monitor-and-ai-call-guard.md
[Hall Monitor]: https://github.com/gmackie/hall-monitor

## Integration and threat boundaries (SCHO-296)

The backend must bind this service as `AI_CALL_GUARD`, await `beforeModelCall` before
invoking a provider, and refuse spending on a denial or guard error. When admission returns
`screenOutput`, buffer the response and await `screenModelOutput` before releasing text;
a screening error or `withhold` must prevent release. Always call `afterModelCall` for an
admitted provider attempt, including failed and aborted streams. Settlement is independent of
whether a response was released or the principal was subsequently revoked.

Use a fresh `callId` for each provider attempt and retry delivery with that same ID only for
the same attempt. Ledger idempotency prevents duplicate holds/charges; it does not authorize
invoking a provider twice. Admission retries recheck current policy, enrollment and model
routing before reusing a held reservation. A revoked hold remains accounted for, because an
already dispatched attempt may still bill; settlement can record that bill after revocation.
Hall Monitor checks use stable per-message/per-output IDs, so the Hall Monitor service must
honor its idempotency contract and reject a changed payload under an existing key.

The threat is an interrupted or retried stream being mistaken for free work, allowing students
to exhaust provider funds while bypassing principal/class limits. Missing counters are never
proof of zero cost. Unknown costs consume the reservation in both limits until reconciliation;
no gateway log means the liability cannot be cleared automatically. Explicit zero counters
without a gateway log are trusted only from the authenticated backend, never from a student.
A reservation is a conservative estimate, not a provider-enforced spending ceiling: actual
bills may exceed it and still count against subsequent admissions. This package's tests use a
real SQLite ledger and service-bound fake Hall Monitor; they do not validate a live classifier
or prove every backend provider path invokes the guard.
