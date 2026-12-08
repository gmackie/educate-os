# ADR-0018: The product family boundary: CourseKeep, ClassCheck and PlayTrek around EducateOS

- Status: Proposed
- Date: 2026-11-23
- Related ADRs: [ADR-0001](0001-district-data-ownership.md), [ADR-0002](0002-package-boundaries.md),
  [ADR-0005](0005-authorization-vocabulary.md), [ADR-0006](0006-playtrek-ip-boundary.md),
  [ADR-0013](0013-educateos-open-core-control-plane.md), [ADR-0014](0014-one-origin-per-district.md),
  [ADR-0017](0017-nathan-gatekeeper-attest-integration.md)
- Related: [RFC 0002](../rfc/0002-integration-fabric.md),
  [plan](../../plans/2026-11-23-product-family-split.html)

## Context

EducateOS validates its AI layer on three LMSes (`docs/educateos/mcp-validation/three-lms.html`):
its own LMS-lite, Google Classroom and Canvas over LTI. LMS-lite is built into the district
application, which also holds identity, roster, policy, AI safety and AI guidance. That makes
EducateOS the system of record for courses, assignments, submissions, gradebooks, quizzes and
discussions as well as the layer that connects the Cloudflare OS AI workspace to a classroom.

Two other projects by the same owner cover adjacent ground:

- **ClassCheck** (`gmackie/classcheck-app`, a mobile client) and its backend **ClassBack**
  (`gmackie/classback`) cover attendance, buses, grades, messaging and much of an SIS. RFC 0002
  already rules out rebuilding ClassBack inside EducateOS.
- **PlayTrek** (`gmackie/playtrek`) is game-based K-8 learning. It already has an LTI 1.3 tool,
  dynamic registration, AGS score return and an MCP server with OAuth 2.1.

Keeping every school function in the EducateOS fork makes the fork harder to review against the
Cloudflare OS kernel (ADR-0002) and couples an optional LMS to the safety layer every district needs.

## Decision

EducateOS is one of four products. Each has one job and owns its own records.

| Product | Owns | Role |
| --- | --- | --- |
| **EducateOS** | Identity, the roster directory (people, schools, terms, offerings, enrollments), policy and approvals, the AI call guard and Hall Monitor, the AI workspace and agents, guidance, planner, Assessment CI suggestions, audit, installer | The education and student-safety layer on Cloudflare OS. Every district runs it. |
| **CourseKeep** (called baseLMS until 2026-12-08) | Courses, modules, pages, assignments, submissions, the official gradebook, quizzes, discussions, announcements, course packages | An optional LMS on Workers and Durable Objects. Districts on Canvas, Classroom or Schoology skip it. Today's LMS-lite moves here. |
| **ClassCheck** | Attendance events (class and, optionally, bus), attendance reporting, chronic-absence analytics, the attendance-taking mobile app | Attendance engine, rostered from EducateOS |
| **PlayTrek** | Game play, per-standard mastery, play evidence, game content | An LTI tool launched from EducateOS or any LMS. Its evidence reaches teachers as suggestions. |

The boundary follows six rules.

1. **MCP is for agents; standards are for systems.** Launch and sign-in use LTI 1.3 or OIDC.
   Rosters use OneRoster 1.2 with EducateOS as the provider. Grades use LTI AGS. Attendance and play
   events use xAPI. MCP is how the AI workspace and outside AI clients act on a product.
2. **Every MCP call carries a person.** EducateOS calls a product's MCP server only through
   `gatekeeper-mcp`, after its own policy engine allows the call, with a short-lived, sender-bound
   token for the signed-in principal (as in ADR-0017). A product must refuse a service-account call
   that reads or changes student data, and must enforce its own scopes as well. Ambience follows the
   existing rule: only user or admin configuration makes a product ambient.
3. **EducateOS holds the roster for everyone.** `educateos-academics`, `educateos-identity` and
   `educateos-integrations` stay in EducateOS, because a district on Canvas still needs them without
   CourseKeep.
4. **Suggestions in EducateOS, official grades in the LMS.** AI evidence, rubric scoring proposals
   and grade suggestions stay in EducateOS. A teacher-approved grade is written to whichever LMS the
   class uses. A score from CourseKeep's auto-grading, PlayTrek or an evaluator is never official until
   a teacher approves it.
5. **Contracts are copies, not code.** Tool lists, scopes and event shapes are versioned documents
   under `docs/educateos/product-contracts/` plus a conformance kit every product passes. No product
   imports another product's packages (ADR-0006).
6. **Customer-owned accounts.** CourseKeep and ClassCheck install into the district's own Cloudflare
   account, as optional components of `launch-educate-os`, and can also run on their own. PlayTrek
   remains a hosted tool, treated like any outside LTI tool under a data processing agreement.

Inside this repository, the district application reaches LMS-lite through the same `LmsProvider`
port it uses for Classroom and Canvas before any code moves. The spin-out then replaces an
in-process implementation with a remote one.

Moderation of student posts stays in EducateOS even when the post lives in CourseKeep, because it is
a student-safety function.

## Consequences

- The number of LMSes EducateOS supports stays at three. CourseKeep takes LMS-lite's place.
- Moving packages to CourseKeep shrinks the fork. The packages are the submission and gradebook parts of
  `educateos-assessment`, `educateos-quizzes`, `educateos-discussions`, `educateos-cartridge`,
  `educateos-ocs` and the LMS screens in the teacher and student UIs. The kernel-delta inventory
  and the maturity table change with them.
- EducateOS's own `/mcp` keeps its school tools. Its LMS tools become a proxy to whichever LMS a class
  uses, or move to CourseKeep's own MCP server.
- RFC 0002 §13.A changes. ClassBack's classroom, grades and communications concepts feed CourseKeep, and
  its attendance feeds ClassCheck. Neither becomes built-in to EducateOS.
- ClassBack code still may not be copied anywhere public until it has a `LICENSE` file
  (`docs/educateos/licensing.md`).
- Moving LMS-lite out waits until pilot gate G1 passes or the in-repo `LmsProvider` port is proven,
  whichever comes later. The port and the shared contracts can start now.
- `apps/mobile` remains the student, teacher and family AI app. ClassCheck becomes the
  attendance app, and EducateOS links out to it.

## Amendments

### 2026-11-29: Phases 4–6

Recorded with the [Phases 4–6 plan](../../plans/2026-11-29-product-split-phases-4-6.html), after
Phases 1–3 passed production acceptance in Riverbend.

1. **ClassCheck is the Cloudflare app in `gmackie/classcheck`.** It runs on Workers, Durable Objects,
   D1 and Queues, with its own parent and driver apps. Attendance is its core. Bus tracking is
   ClassCheck's own module and never part of EducateOS. ClassBack (the Go backend) and
   `classcheck-app` (its Expo client) are retired. The old API host no longer answers. ClassBack
   gets its MIT license before it is archived, so its reference code stays reusable.
2. **Demo districts move to CourseKeep before pilot gate G1; real students do not.** The synthetic demo
   districts move one at a time (Prairie first, Riverbend late, Northfield last), with the in-process
   LMS-lite kept as rollback. A district with real students moves only after G1 is met, and then
   straight onto CourseKeep.
3. **District calls to CourseKeep carry a district-signed grant.** The record queries (archive,
   learner record, export, health, grade-return approval) go over a service binding. The binding
   is the transport, not the credential. Each call carries a short-lived grant signed by the
   district, naming one district, limited to read queries. It also names the person it acts for
   whenever there is one (the administrator exporting, the student taking their archive), and
   CourseKeep checks that person against its own records. A grant with no person in it is only for
   background jobs. A shared service secret is not used.
4. **CourseKeep is public under Apache-2.0** from the start of Phase 4b, because its code comes from
   this public repository and districts install it from source. "baseLMS" stays the code name until
   4b lands. It is then named alongside EducateOS, ClassCheck and PlayTrek, before any district
   installs it.

### 2026-12-08: No real district is live

Recorded with the update to the [Phases 4–6 plan](../../plans/2026-11-29-product-split-phases-4-6.html),
after Phases 4a and 4b landed (#551, #552, #554, #557 and CourseKeep #1).

1. **Every district is synthetic.** The owner confirmed that no real district is live. Northfield,
   the five demo districts and staging are demonstration and development installations.
2. **The synthetic districts move to CourseKeep together.** This replaces the one-at-a-time order of
   item 2 above. There is no week of side-by-side reads. The check is the round trip (a district's
   export imports into CourseKeep and exports again unchanged) and the district's acceptance script
   passing on CourseKeep.
3. **LMS-lite is not kept as a rollback path.** Once CourseKeep takes the writes and the synthetic
   districts have switched, the in-process LMS-lite, its packages and its stores are removed
   (Phase 6) without waiting a release. A synthetic district recovers from its export or its seed.
4. **A community installation is not a synthetic district.** Safranek
   ([ADR-0016](0016-community-installations-and-home-learning.md)) holds a real family's data. It
   moves last, by export and import, and its export is kept until the family's records are checked
   in CourseKeep. LMS-lite's stores are not removed from its Worker before then.
5. **A district with real students is unchanged.** It waits for G1 and installs straight onto
   CourseKeep.

The decision removes waiting, not work. CourseKeep serves the records and takes no writes yet, so no
LMS-lite code leaves this repository until Phase 4c moves the write paths and the screens.

### 2026-12-08: baseLMS is named CourseKeep

1. **The LMS is CourseKeep.** The owner chose the name on 2026-12-08, as item 4 of the 2026-11-29
   amendment requires once Phase 4b has landed and before any district installs it. This closes open
   question 4 of the Phases 4–6 plan. A keep holds what is yours: the district's own course records
   and official gradebook, in its own account. The name sits with EducateOS, ClassCheck and PlayTrek
   as a plain two-word compound. "baseLMS" was the placeholder. Pull requests, issues and commits
   from before this date use it.
2. **Renamed before the first deploy.** The repository is `gmackie/coursekeep`, the ForgeGraph app
   is `coursekeep` and the Worker is `coursekeep`. No Worker, Durable Object namespace, secret or
   district configuration carried the old name.
3. **In this repository** the service binding is `COURSEKEEP`, and `DISTRICT_CONFIG.lms.provider`
   takes `"coursekeep"`. `"baselms"` is not accepted, because no deployed district had set it.
   Role names stay: the `lms` contract and tools, the `lms:*` scopes and the `LmsProvider` port name
   the job, not the product, and so does LMS-lite, the built-in LMS that CourseKeep replaces.
4. **The repository is still private.** Item 4 of the 2026-11-29 amendment (public under
   Apache-2.0) stands and has not been carried out.

## Alternatives considered

- **Keep everything in EducateOS.** This makes the fork harder to keep thin and forces every district
  to carry an LMS.
- **MCP as the only integration.** It doesn't cover launch, single sign-on, bulk roster or grade
  return, which the education standards already solve and EducateOS already speaks.
- **Hosted CourseKeep.** This would move student work out of the district's account and break ADR-0001.
