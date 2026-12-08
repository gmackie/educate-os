# Scopes

- Version: 1.0.0
- Builds on: [ADR-0005](../adr/0005-authorization-vocabulary.md) (actions, resource kinds,
  classifications), [ADR-0017](../adr/0017-nathan-gatekeeper-attest-integration.md) (`lms:read`,
  `lms:draft`, `lms:write`, `mcp:tools`)

A scope says which of a product's tools a token may call. It never grants a record: the product
still authorizes each call against its roster and policy with the ADR-0005 action, resource kind and
classification listed for each tool in its contract. Scopes are product-prefixed, so a scope for one
product never opens another's tools.

## Transport scope

| Scope | Meaning |
| --- | --- |
| `mcp:tools` | Opens a product's MCP endpoint at all (as ADR-0017 uses it for the district `/mcp`). Every token carries it alongside the tool's scope. On its own it calls nothing. |

## CourseKeep: `lms:*`

ADR-0017's three scopes, unchanged. Each level includes the levels below it: a token with
`lms:write` may call `lms:draft` and `lms:read` tools, as Nathan's scope bridge already treats them.

| Scope | Tools | ADR-0005 actions | Kinds | Classifications | Teacher approval |
| --- | --- | --- | --- | --- | --- |
| `lms:read` | Reads: calendar, modules, assignments, submissions, submitted work, gradebook, quizzes, quiz results and attempts, discussions, announcements | `read`, `list`, `invoke-tool` | `district`, `course-content`, `activity`, `submission`, `gradebook`, `quiz`, `quiz-attempt`, `discussion-topic`, `discussion-post`, `announcement` | `district-internal`, `course`, `teacher-only` | No |
| `lms:draft` | Drafts only their author sees: `create_module`, `create_quiz`, `grade_quiz_item` (a score proposal) | `create`, `review` | `course-content`, `quiz`, `quiz-attempt` | `teacher-only`, `course` | Only where the district disallows drafts |
| `lms:write` | Changes students can see: pages, module placement and publishing, assignments, quiz edits and publishing, discussion topics and posts, announcements | `create`, `update` | `course-content`, `activity`, `quiz`, `discussion-topic`, `discussion-post`, `announcement` | `teacher-only`, `course` | Always |

No scope reaches an `official-grade`. Approving or releasing an official grade is a person's own
decision in the LMS, never delegated (ADR-0018 rule 4; `official-grade` is not a delegable kind).

## ClassCheck: `attendance:*`

`attendance:write` includes `attendance:read`.

| Scope | Tools | ADR-0005 actions | Kinds | Classifications | Teacher approval |
| --- | --- | --- | --- | --- | --- |
| `attendance:read` | `get_class_attendance`, `get_student_attendance`, `get_chronic_absence_report` | `read`, `list` | `attendance-record` (proposed) | `teacher-only` (a class's marks, the chronic-absence report), `course` (one student's own marks) | No |
| `attendance:write` | `record_attendance`, `correct_attendance` | `create`, `update` | `attendance-record` (proposed) | `course` | Always |

**Proposed kind.** ADR-0005's vocabulary is closed and has no attendance kind. This contract
proposes `attendance-record`: one student's mark in one class on one day, owned by the student,
`course`, at the offering scope. The class view is `teacher-only`. Adding it to
`@educateos/contracts` is a contract change for EducateOS and lands with EducateOS's own attendance
integration. Until then EducateOS authorizes attendance calls as `invoke-tool` on the `offering`.

## PlayTrek: `play:*`

| Scope | Tools | ADR-0005 actions | Kinds | Classifications | Teacher approval |
| --- | --- | --- | --- | --- | --- |
| `play:read` | `list_play_activities`, `get_class_mastery`, `get_student_mastery`, `get_standards_coverage`, `list_students_needing_help` | `read`, `list` | `activity` (the activity catalog), `learning-guidance` (mastery and needs-help, which are suggestions) | `course`, `teacher-only` | No |

PlayTrek's own MCP server names its scopes for its own reports and worlds (`reports:read`,
`worlds:write`, `transcripts:read`, `live_worlds:*`). For the family contract, `play:read` covers what
its report scopes cover. Creating worlds, reading transcripts and steering live worlds are not part
of v1. A later minor version may add `play:write` for assigning activities, with teacher approval.

Play evidence is a suggestion, never a grade. Mastery is read as `learning-guidance`. A PlayTrek
score becomes official only when a teacher approves it in the class's LMS (ADR-0018 rule 4), and
that write is the LMS's `lms:write` concern, not PlayTrek's.

## Rules for every scope

- A product MUST refuse a call whose token lacks the tool's scope, even when the token has the
  transport scope or another product's scopes.
- EducateOS mints a token with the narrowest scopes the call needs, never more than the person's
  delegation allows. A delegation's actions bound the scope: a delegation without `create`/`update`
  never yields `lms:write` or `attendance:write`.
- A new scope is a minor version of this document. Changing what an existing scope opens is a
  major version.
