# ClassCheck attendance MCP contract (`attendance-mcp`)

- Version: 1.0.0
- Product: ClassCheck (the attendance engine; its backend is ClassBack)
- Manifest: [`schemas/attendance/tools.json`](schemas/attendance/tools.json) (authoritative; this
  table is a copy)
- Identity: [identity.md](identity.md). Scopes: [scopes.md](scopes.md#classcheck-attendance).
  Events: [events.md](events.md#attendance-marks). Common rules:
  [README](README.md#common-rules-for-every-mcp-contract)

ClassCheck owns attendance events, attendance reporting and chronic-absence analytics, and is
rostered from EducateOS (ADR-0018). This contract is what an agent may do with them. Bus attendance
is not part of v1.

## The attendance record

Every tool reads or writes the same record. ClassBack's `AttendanceRecord` keeps its field names:

| Field | Type | Meaning |
| --- | --- | --- |
| `studentId` | string | The student's EducateOS principal ID, never a name or an email |
| `classId` | string | The class's EducateOS offering ID |
| `date` | `YYYY-MM-DD` | The school day, in the school's time zone |
| `status` | `present` \| `absent` \| `tardy` \| `excused` | The mark |
| `checkInTime` | date-time or null | When the student checked in, for `present` and `tardy` |
| `notes` | string (at most 500) or null | A staff note |
| `recordedBy` | string | The EducateOS principal ID of the staff member who took or last corrected the mark |

An attendance mark is an official record. Agents read marks, and propose marks or corrections.
A teacher always approves a proposal in ClassCheck before it is recorded.

## Tools

| Tool | Description | Scope | ADR-0005 action | Effect | Teacher approval | `autoApprovable` | Student data | Resource (kind / classification) | Schemas |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `correct_attendance` | Correct one recorded attendance mark, with a reason. Always waits for the teacher to approve it in ClassCheck. | `attendance:write` | `update` | write | Yes | true | Yes | `attendance-record` (proposed) / `course` | [in](schemas/attendance/correct_attendance.input.json) / [out](schemas/attendance/correct_attendance.output.json) |
| `get_chronic_absence_report` | List the students in a class whose absence rate is at or above a threshold (chronic absence is commonly 10% of enrolled days). | `attendance:read` | `list` | read | No | n/a (read) | Yes | `attendance-record` (proposed) / `teacher-only` | [in](schemas/attendance/get_chronic_absence_report.input.json) / [out](schemas/attendance/get_chronic_absence_report.output.json) |
| `get_class_attendance` | Read a class's attendance marks for one school day or a date range. | `attendance:read` | `list` | read | No | n/a (read) | Yes | `attendance-record` (proposed) / `teacher-only` | [in](schemas/attendance/get_class_attendance.input.json) / [out](schemas/attendance/get_class_attendance.output.json) |
| `get_student_attendance` | Read one student's attendance marks and totals, in one class or every class the caller may see. | `attendance:read` | `read` | read | No | n/a (read) | Yes | `attendance-record` (proposed) / `course` | [in](schemas/attendance/get_student_attendance.input.json) / [out](schemas/attendance/get_student_attendance.output.json) |
| `record_attendance` | Take attendance for a class on one school day. Always waits for the teacher to approve it in ClassCheck before it is recorded. | `attendance:write` | `create` | write | Yes | true | Yes | `attendance-record` (proposed) / `course` | [in](schemas/attendance/record_attendance.input.json) / [out](schemas/attendance/record_attendance.output.json) |

## Notes

- **Approval.** `record_attendance` and `correct_attendance` answer `approval-required`
  (`needs: "approval"`), and their output schema describes the `value` once a teacher has approved.
  ClassCheck never records an agent's mark directly.
- **`autoApprovable: true`** for both writes. Neither deletes, publishes, spends, changes sharing
  or reaches anyone outside the class, so no opt-out rule applies. The verdict governs only the
  Workshop's submission. ClassCheck's teacher approval still applies to every call.
- **Corrections keep history.** `correct_attendance` records `reason` and the previous status. A
  correction is a new event in the xAPI stream ([events.md](events.md#attendance-marks)), never an
  edit of the old one.
- **Date ranges.** `get_class_attendance` covers at most 31 days per call. A product refuses a
  longer range with `validation-failed`.
- **Chronic absence.** `absenceRate` is `absentDays / enrolledDays` (unexcused and excused absences
  both count, as the federal definition counts them). `excused` and `tardy` marks are reported, not
  hidden. A district may set its own threshold; 10% is the default.
- **Proposed kind.** `attendance-record` is not yet in ADR-0005's vocabulary
  ([scopes.md](scopes.md#classcheck-attendance)).
- Probes: `get_class_attendance` (read) and `get_student_attendance` (student data).
