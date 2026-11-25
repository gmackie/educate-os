# baseLMS MCP contract (`lms-mcp`)

- Version: 1.1.0
- Product: baseLMS (placeholder name), and until the spin-out, the built-in LMS-lite
- Manifest: [`schemas/lms/tools.json`](schemas/lms/tools.json) (authoritative; this table is a copy)
- Identity: [identity.md](identity.md). Scopes: [scopes.md](scopes.md). Common rules:
  [README](README.md#common-rules-for-every-mcp-contract)

These are the 28 tools `packages/educateos-external-mcp/src/tool-products.ts` classifies as `lms`,
under the names LMS-lite already uses. Moving LMS-lite out of EducateOS therefore changes no tool
name an agent or a saved prompt knows. The input schemas are generated from LMS-lite's routes (see
the [README](README.md#where-the-schemas-come-from)).

Not in this contract, and staying in EducateOS (ADR-0018): feedback comments, rubric criterion
scores, releasing feedback, grade proposals and pending grades, moderation of student posts (a
student-safety function even when the post lives in baseLMS), the weekly family note, curriculum
activities, the course library, resources, workspaces, planner, guidance and recipes, and the
`lms-bridge` tools (Classroom grades, LTI connections and rosters, grade return). Directory tools
(schools, terms, courses, offerings, enrollments, principals) stay with EducateOS, which holds the
roster for every product (ADR-0018 rule 3).

Approving or releasing an **official grade** is never an MCP tool. A teacher does it in the LMS.

## Tools

*Effect* is what the call does: `read`; `draft` (only its author sees it); `write` (others can see
it). *(publishes)* marks a write that passes a governance gate. *Teacher approval* follows the
[README's rule 8](README.md#common-rules-for-every-mcp-contract), and `autoApprovable` its rule 9.

| Tool | Description | Scope | ADR-0005 action | Effect | Teacher approval | `autoApprovable` | Student data | Resource (kind / classification) | Schemas |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `add_course_page` | Add a new content page inside a course module. | `lms:write` | `create` | write | Yes | true | No | `course-content` / `teacher-only` | [in](schemas/lms/add_course_page.input.json) / [out](schemas/lms/add_course_page.output.json) |
| `create_announcement` | Post an announcement to a class offering (requires confirmation). | `lms:write` | `create` | write | Yes | false | No | `announcement` / `course` | [in](schemas/lms/create_announcement.input.json) / [out](schemas/lms/create_announcement.output.json) |
| `create_discussion_post` | Post a staff reply inside a class discussion topic (requires confirmation). | `lms:write` | `create` | write | Yes | true | No | `discussion-post` / `course` | [in](schemas/lms/create_discussion_post.input.json) / [out](schemas/lms/create_discussion_post.output.json) |
| `create_discussion_topic` | Create a new discussion topic in a class offering. | `lms:write` | `create` | write | Yes | true | No | `discussion-topic` / `course` | [in](schemas/lms/create_discussion_topic.input.json) / [out](schemas/lms/create_discussion_topic.output.json) |
| `create_module` | Create a new draft module in a class offering. | `lms:draft` | `create` | draft | Only if the district disallows drafts | true | No | `course-content` / `teacher-only` | [in](schemas/lms/create_module.input.json) / [out](schemas/lms/create_module.output.json) |
| `create_quiz` | Create a draft quiz (multiple choice, multiple select, true/false, numeric, short answer, essay). | `lms:draft` | `create` | draft | Only if the district disallows drafts | true | No | `quiz` / `teacher-only` | [in](schemas/lms/create_quiz.input.json) / [out](schemas/lms/create_quiz.output.json) |
| `get_assignment` | Get one assignment's full settings, due date, late policy, and starter materials. | `lms:read` | `read` | read | No | n/a (read) | No | `activity` / `course` | [in](schemas/lms/get_assignment.input.json) / [out](schemas/lms/get_assignment.output.json) |
| `get_discussion_thread` | Read a discussion topic and its threaded posts. | `lms:read` | `read` | read | No | n/a (read) | Yes | `discussion-post` / `course` | [in](schemas/lms/get_discussion_thread.input.json) / [out](schemas/lms/get_discussion_thread.output.json) |
| `get_gradebook` | Read official scores and teacher marks. For named assignments, pass their IDs in `assignmentIds`. Omit `assignmentIds` for the full class grid and totals. A column's `pointsPossible` is the largest maximum recorded on its official grades. Null means no official grade exists yet. Recording the first grade fills it automatically. Read the assigned scoring scale with EducateOS's `get_assignment_rubric`. | `lms:read` | `read` | read | No | n/a (read) | Yes | `gradebook` / `teacher-only` | [in](schemas/lms/get_gradebook.input.json) / [out](schemas/lms/get_gradebook.output.json) |
| `get_my_calendar` | Get upcoming class deadlines, quiz windows, and schedule events. | `lms:read` | `invoke-tool` | read | No | n/a (read) | No | `district` / `district-internal` | [in](schemas/lms/get_my_calendar.input.json) / [out](schemas/lms/get_my_calendar.output.json) |
| `get_quiz` | Get one quiz's full definition and questions (staff view). | `lms:read` | `read` | read | No | n/a (read) | No | `quiz` / `teacher-only` | [in](schemas/lms/get_quiz.input.json) / [out](schemas/lms/get_quiz.output.json) |
| `get_quiz_attempt` | Inspect one student's quiz attempt answers and item scores. | `lms:read` | `read` | read | No | n/a (read) | Yes | `quiz-attempt` / `course` | [in](schemas/lms/get_quiz_attempt.input.json) / [out](schemas/lms/get_quiz_attempt.output.json) |
| `get_quiz_results` | Read quiz attempt results and summary statistics for a class quiz. | `lms:read` | `read` | read | No | n/a (read) | Yes | `quiz-attempt` / `teacher-only` | [in](schemas/lms/get_quiz_results.input.json) / [out](schemas/lms/get_quiz_results.output.json) |
| `get_submitted_work` | Read one submitted text or file at its submitted revision. Find the submission and artifact IDs with `list_submissions`. Return each item in a separate tool result so other work stays available if one result is withheld. | `lms:read` | `read` | read | No | n/a (read) | Yes | `submission` / `course` | [in](schemas/lms/get_submitted_work.input.json) / [out](schemas/lms/get_submitted_work.output.json) |
| `grade_quiz_item` | Score an essay or rescore an item on a student's quiz attempt (remains a proposal until released in EducateOS). | `lms:draft` | `review` | draft | Only if the district disallows drafts | true | Yes | `quiz-attempt` / `course` | [in](schemas/lms/grade_quiz_item.input.json) / [out](schemas/lms/grade_quiz_item.output.json) |
| `list_announcements` | List announcements for a class offering. | `lms:read` | `list` | read | No | n/a (read) | No | `announcement` / `course` | [in](schemas/lms/list_announcements.input.json) / [out](schemas/lms/list_announcements.output.json) |
| `list_assignments` | List assignments in a class offering. | `lms:read` | `list` | read | No | n/a (read) | No | `activity` / `course` | [in](schemas/lms/list_assignments.input.json) / [out](schemas/lms/list_assignments.output.json) |
| `list_discussions` | List discussion topics in a class offering. | `lms:read` | `list` | read | No | n/a (read) | No | `discussion-topic` / `course` | [in](schemas/lms/list_discussions.input.json) / [out](schemas/lms/list_discussions.output.json) |
| `list_modules` | List a class offering's course outline: modules, pages, and placed activities. | `lms:read` | `list` | read | No | n/a (read) | No | `course-content` / `teacher-only` | [in](schemas/lms/list_modules.input.json) / [out](schemas/lms/list_modules.output.json) |
| `list_quizzes` | List quizzes in a class offering. | `lms:read` | `list` | read | No | n/a (read) | No | `quiz` / `teacher-only` | [in](schemas/lms/list_quizzes.input.json) / [out](schemas/lms/list_quizzes.output.json) |
| `list_submissions` | List submitted attempts once per requested assignment. Compare with `get_roster` when accounting for every student. If no attempt is visible, report “no submission on record”. Draft progress is unknown. Through the due time, label it “not yet due” and exclude it from missing-work lists. Report it as past due only after the deadline that applies to the student. Report an official missing or excused mark only if the gradebook records it. | `lms:read` | `list` | read | No | n/a (read) | Yes | `submission` / `course` | [in](schemas/lms/list_submissions.input.json) / [out](schemas/lms/list_submissions.output.json) |
| `place_module_activity` | Place an installed class activity inside a course module. | `lms:write` | `update` | write | Yes | true | No | `course-content` / `course` | [in](schemas/lms/place_module_activity.input.json) / [out](schemas/lms/place_module_activity.output.json) |
| `publish_quiz` | Publish or unpublish a quiz for students (requires confirmation). | `lms:write` | `update` | write (publishes) | Yes | false | No | `quiz` / `course` | [in](schemas/lms/publish_quiz.input.json) / [out](schemas/lms/publish_quiz.output.json) |
| `update_assignment` | Update an assignment's title, due date, late policy, attempt limit or feedback visibility (requires confirmation). | `lms:write` | `update` | write | Yes | true | No | `activity` / `course` | [in](schemas/lms/update_assignment.input.json) / [out](schemas/lms/update_assignment.output.json) |
| `update_course_page` | Update the title or markdown body of a course page. | `lms:write` | `update` | write | Yes | true | No | `course-content` / `teacher-only` | [in](schemas/lms/update_course_page.input.json) / [out](schemas/lms/update_course_page.output.json) |
| `update_discussion_topic` | Edit, lock, unlock, pin, or unpin a discussion topic (requires confirmation). | `lms:write` | `update` | write | Yes | true | No | `discussion-topic` / `course` | [in](schemas/lms/update_discussion_topic.input.json) / [out](schemas/lms/update_discussion_topic.output.json) |
| `update_module` | Rename, publish, or unpublish a module in a class offering. | `lms:write` | `update` | write | Yes | false | No | `course-content` / `course` | [in](schemas/lms/update_module.input.json) / [out](schemas/lms/update_module.output.json) |
| `update_quiz` | Edit a quiz's title, instructions, time limit, or questions. | `lms:write` | `update` | write | Yes | true | No | `quiz` / `teacher-only` | [in](schemas/lms/update_quiz.input.json) / [out](schemas/lms/update_quiz.output.json) |

## Notes

- **`autoApprovable: false`**. `update_module` and `publish_quiz` can publish to students, which is
  a governance gate (opt-out rule 5). `create_announcement` reaches guardians, who are outside the
  bound class (rule 2). Every other write and draft is `true`, the default.
- **Student data** marks the tools that return a student's work, scores or posts. A service-account
  token is refused on them ([identity.md](identity.md#5-service-accounts-never-read-student-data)).
  The kit's default probes are `list_assignments` (read) and `get_gradebook` (student data).
- **Effects.** LMS-lite records `publish_quiz`'s effect as `publish`. The contract has three
  effects, so it is a `write` with `publishes: true`.
- **Outputs.** v1 pins inputs only. Each output schema is empty with a description. In a scoped
  `get_gradebook` response, each column gives its assignment ID, title, due date and
  `pointsPossible`. Each student row gives their ID, display name and selected cells in column
  order. A cell has its assignment ID and any official score, version or teacher mark. If any
  selected ID is unavailable in the offering, the call returns `not-found`.
- **IDs.** Offering, assignment, module, quiz, topic and attempt IDs keep LMS-lite's prefixed forms
  (`off_`, `asg_`, `cmod_`, `qz_`, ...). The input schemas carry the patterns.
