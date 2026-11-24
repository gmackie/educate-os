# Event profiles (xAPI)

- Version: 1.0.0
- Applies to: ClassCheck (attendance marks), PlayTrek (play evidence), and EducateOS as the
  Learning Record Store (LRS) that receives them
- Standard: xAPI 2.0 (IEEE 9274.1.1), statements sent to the district's LRS endpoint over its
  statement API

ADR-0018 rule 1 sends attendance and play events between systems over xAPI, not MCP. This document
is the profile each product's statements follow, so EducateOS can read attendance and evidence from
any conforming product without product-specific code. The profile IRIs below are placeholders under
the `educateos.example` domain until the family publishes them at a permanent address. A product
MUST use them exactly as written for v1.

## Actors: issuer-qualified principals, never names or emails

Every person is identified by an xAPI **account** whose `homePage` is the EducateOS issuer (the
district's origin) and whose `name` is the EducateOS principal ID: the same `(iss, sub)` pair as the
[identity profile](identity.md#2-who-the-token-names).

```json
{ "objectType": "Agent", "account": { "homePage": "https://educateos.district.example", "name": "prn_example-student" } }
```

- A statement MUST NOT carry `mbox`, `mbox_sha1sum`, `openid` or an actor `name`.
- A product never sends a person EducateOS has not rostered to it.
- Classes are identified the same way, with their EducateOS offering IDs, in
  `context.contextActivities.grouping` as `https://educateos.district.example/offerings/<offeringId>`
  with type `http://adlnet.gov/expapi/activities/course`.
- `authority` is the product's own LRS credential (an Agent with an account at the product's
  origin), so EducateOS knows which product asserted the statement.
- `context.registration` is not used. `context.platform` is the product name (`ClassCheck`,
  `PlayTrek`).

## Attendance marks

Profile IRI: `https://educateos.example/xapi/profiles/attendance/v1`
(in `context.contextActivities.category`).

One statement per mark, sent when the mark is recorded, which is after a teacher approved it if an
agent proposed it ([attendance-mcp.md](attendance-mcp.md)).

| Part | Value |
| --- | --- |
| `actor` | The **student** (account as above) |
| `verb` | `https://educateos.example/xapi/verbs/marked-present`, `.../marked-absent`, `.../marked-tardy` or `.../marked-excused` (display `marked present`, and so on) |
| `object` | Activity `https://educateos.district.example/offerings/<offeringId>/sessions/<YYYY-MM-DD>`, type `https://educateos.example/xapi/activities/class-session` |
| `timestamp` | When the mark applies: the check-in time if there was one, otherwise the start of the school day in the school's time zone |
| `context.instructor` | The staff member who recorded the mark (account as above), the record's `recordedBy` |
| `context.contextActivities.grouping` | The class (offering) |

Required `context.extensions`:

| Extension IRI | Value |
| --- | --- |
| `https://educateos.example/xapi/extensions/attendance-date` | The school day, `YYYY-MM-DD` |
| `https://educateos.example/xapi/extensions/attendance-status` | `present`, `absent`, `tardy` or `excused` (the same as the verb, for readers that filter on one field) |

Optional `context.extensions`:

| Extension IRI | Value |
| --- | --- |
| `https://educateos.example/xapi/extensions/check-in-time` | RFC 3339 date-time |
| `https://educateos.example/xapi/extensions/corrects` | The `id` of the statement this one corrects |
| `https://educateos.example/xapi/extensions/correction-reason` | The reason given to `correct_attendance` (at most 500 characters) |

A record's `notes` are never sent. Staff notes stay in ClassCheck.

**Corrections.** A correction is a new statement with the new status and the `corrects` extension.
The old statement is then voided with the standard `http://adlnet.gov/expapi/verbs/voided` statement,
so an LRS that honours voiding shows only the current mark, and one that keeps history keeps both.

## Play evidence

Profile IRI: `https://educateos.example/xapi/profiles/play-evidence/v1`.

PlayTrek sends one statement per piece of evidence about one standard. That is a completed level,
a challenge, or an assessment moment inside a game. It does not send one per click.

| Part | Value |
| --- | --- |
| `actor` | The **student** |
| `verb` | `http://adlnet.gov/expapi/verbs/attempted`, `http://adlnet.gov/expapi/verbs/completed`, `http://adlnet.gov/expapi/verbs/passed` or `http://adlnet.gov/expapi/verbs/failed` |
| `object` | The PlayTrek activity, IRI at PlayTrek's origin (for example `https://play.example/activities/<activityId>`), type `https://educateos.example/xapi/activities/play-activity` |
| `result.score.scaled` | The evidence's score, -1 to 1 (usually 0 to 1) when the moment was scored |
| `result.success`, `result.completion` | As the verb says |
| `context.contextActivities.grouping` | The class (offering) the student was playing for, when the launch named one |
| `timestamp` | When the evidence happened |

Required `result.extensions`:

| Extension IRI | Value |
| --- | --- |
| `https://educateos.example/xapi/extensions/standard` | The standard the evidence is about: a CASE item URI or the district's approved code |
| `https://educateos.example/xapi/extensions/mastery-estimate` | The product's mastery estimate for this student and standard after this evidence, 0 to 1 |

Optional `result.extensions`:

| Extension IRI | Value |
| --- | --- |
| `https://educateos.example/xapi/extensions/evidence-count` | How many pieces of evidence the estimate now rests on |
| `https://educateos.example/xapi/extensions/needs-help` | One of `low-mastery`, `stalled`, `repeated-errors`, `no-recent-play` when this evidence made the student need help |

**Evidence is a suggestion.** EducateOS stores play evidence as `learning-guidance` and may show
it to a teacher, propose a grade from it, or align it to a goal. It never turns a play statement into
an official grade without a teacher's approval (ADR-0018 rule 4). AGS score return from a PlayTrek
launch is a separate, standard flow. Its score also stays unofficial until the teacher approves it
in the class's LMS.

Statements never carry free text a student wrote (`result.response` is not used), chat, audio or
images.

## Delivery

- Products send statements to the district LRS URL EducateOS gives them at registration, with a
  credential scoped to `statements/write` for that product only.
- Statements are idempotent by `id` (a UUID the product chooses). A product retries on 5xx and on
  network failure and stops on 4xx.
- EducateOS refuses a statement whose actor account `homePage` is not its own issuer, or whose
  `name` is not a rostered principal, and refuses any statement that carries a forbidden identifier.
