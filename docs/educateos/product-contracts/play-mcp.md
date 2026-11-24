# PlayTrek play MCP contract (`play-mcp`)

- Version: 1.0.0
- Product: PlayTrek (game-based K-8 learning, an LTI 1.3 tool with its own MCP server)
- Manifest: [`schemas/play/tools.json`](schemas/play/tools.json) (authoritative; this table is a copy)
- Identity: [identity.md](identity.md). Scopes: [scopes.md](scopes.md#playtrek-play).
  Events: [events.md](events.md#play-evidence). Common rules:
  [README](README.md#common-rules-for-every-mcp-contract)

PlayTrek is launched from EducateOS or any LMS over LTI 1.3 and returns scores over LTI AGS. Those
are standards, not this contract. This contract is the read-only reporting surface an agent uses to
help a teacher: which activities exist, what play evidence says about each student's mastery of
each standard, and who may need help. PlayTrek's own MCP server already reports these through its
class mastery grid, standards coverage and students-needing-help tools. The family contract fixes
names and shapes that EducateOS's agents can rely on. It is written from those reports' purpose, not
copied from PlayTrek's code (ADR-0006).

**Evidence is a suggestion.** Mastery levels and needs-help reasons are evidence for a teacher, read
as `learning-guidance`. They are never grades, and none of these tools writes one (ADR-0018 rule 4).

## Tools

| Tool | Description | Scope | ADR-0005 action | Effect | Teacher approval | `autoApprovable` | Student data | Resource (kind / classification) | Schemas |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `get_class_mastery` | Read the class mastery grid: each student's estimated mastery of each standard from play evidence. Suggestions only; official grades stay in the LMS. | `play:read` | `list` | read | No | n/a (read) | Yes | `learning-guidance` / `teacher-only` | [in](schemas/play/get_class_mastery.input.json) / [out](schemas/play/get_class_mastery.output.json) |
| `get_standards_coverage` | Read which standards a class's play has covered: activities available, students who attempted and students estimated to have mastered each one. Counts only, no student IDs. | `play:read` | `read` | read | No | n/a (read) | No | `learning-guidance` / `teacher-only` | [in](schemas/play/get_standards_coverage.input.json) / [out](schemas/play/get_standards_coverage.output.json) |
| `get_student_mastery` | Read one student's estimated mastery by standard in a class, from play evidence. | `play:read` | `read` | read | No | n/a (read) | Yes | `learning-guidance` / `course` | [in](schemas/play/get_student_mastery.input.json) / [out](schemas/play/get_student_mastery.output.json) |
| `list_play_activities` | List the PlayTrek activities (worlds and levels) available to a class, optionally those aligned to one standard. | `play:read` | `list` | read | No | n/a (read) | No | `activity` / `course` | [in](schemas/play/list_play_activities.input.json) / [out](schemas/play/list_play_activities.output.json) |
| `list_students_needing_help` | List students in a class whom play evidence suggests need help, with the reasons. A suggestion for the teacher to review. | `play:read` | `list` | read | No | n/a (read) | Yes | `learning-guidance` / `teacher-only` | [in](schemas/play/list_students_needing_help.input.json) / [out](schemas/play/list_students_needing_help.output.json) |

## Notes

- **Mastery** is a number from 0 to 1 with the count of evidence behind it and when it last changed.
  A product documents how it estimates mastery. The contract fixes only the range, so a teacher can
  compare products, not the model behind them.
- **Standards** are CASE item URIs where the district has a CASE framework, otherwise the district's
  approved codes. These are the same identifiers EducateOS's `standards-release` uses.
- **Needs-help reasons** are a closed set in v1: `low-mastery`, `stalled`, `repeated-errors`,
  `no-recent-play`. A new reason is a minor version, so callers must tolerate unknown reasons from a
  newer product.
- **Coverage is aggregate.** `get_standards_coverage` returns counts, never student IDs, so it is
  not marked student data. A product may answer it to a service-account token.
- **Transcripts and live worlds** (PlayTrek's `transcripts:read` and `live_worlds:*`) are not in v1.
  A transcript can hold what a child typed or said, which v1 keeps out of an agent's reach.
- Probes: `list_play_activities` (read) and `get_class_mastery` (student data).
