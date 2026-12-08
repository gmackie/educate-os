# @educateos/lms-records

The built-in LMS's records: assignments bound to offerings and their settings, starter material,
immutable digest-pinned submission snapshots and their receipts, feedback records, grade
proposals, teacher-approved official grade versions, and the gradebook, with the record store, its
Durable Object implementation and the narrow record queries.

[ADR-0018](../../docs/educateos/adr/0018-product-family-boundary.md) moves the built-in LMS
(LMS-lite) into a separate product, CourseKeep. This package is step 4a of that plan (issue #545): it
splits the LMS's records out of `@educateos/assessment`, which held both them and EducateOS's
assessment code. Rule 4 of the ADR draws the line: suggestions belong to EducateOS, official
records belong to the LMS. Where a type is shared by both sides, the LMS owns the record shape and
EducateOS imports the type.

This package is a library, not a deployable Worker. It has no `wrangler.jsonc`.

## Who may import it

`packages/educateos-district-app/__tests__/lms-records-boundary.test.ts` enforces this. The LMS
packages (`educateos-lms-records`, `-quizzes`, `-discussions`, `-ocs`), the composition root and
`LmsProvider` in `educateos-district-app`, `educateos-district-worker`, `educateos-demo`,
`educateos-pilot-gate`, `educateos-harness`, `educateos-fixtures` and test files may import it.
Other code reaches the LMS's records through the `LmsProvider` port or `AssessmentRecordQueries`.
The files outside that list that still import this package are pinned in the test, and the list may
only shrink.

## Storage

Nothing about storage changed in the move. `DurableObjectAssessmentRecordStore` keeps its name and
its table, `educateos_assessment_records`, so existing Durable Object data reads as before. The
Durable Object classes that host it are defined in `educateos-district-worker` and are unchanged.

## The export map

Each export of the old `@educateos/assessment`, and the side it now belongs to.

### `model.ts`: record shapes (all LMS)

| Export | Side | Reason |
| --- | --- | --- |
| `recordFormat` | both | A helper for versioned record formats. The LMS uses it for receipts and grade versions; `@educateos/assessment` keeps its own copy for Assessment CI's and AI feedback's formats, so neither side imports the other for it. |
| `AssignmentId` | LMS | Identifies an assignment, an LMS record. |
| `FeedbackCommentId` | LMS | Identifies a comment stored in a feedback record. |
| `GradeProposalId` | LMS | Identifies a grade proposal, an LMS record. |
| `RubricReleaseRef` | LMS | Stored in an assignment's settings and in each submission. Assessment CI imports it to name the rubric it scores against. |
| `LatePolicy` | LMS | An assignment setting. |
| `FeedbackVisibility` | LMS | An assignment setting. |
| `AssignmentBinding` | LMS | The assignment record. |
| `NewAssignment` | LMS | What creating an assignment takes. |
| `AssignmentPatch` | LMS | A change to an assignment's settings. |
| `StarterMaterial` | LMS | Starter material published to an assignment. |
| `SubmissionItem` | LMS | One revision captured by a submission. Assessment CI imports it to digest the work it evaluates. |
| `SubmissionTiming` | LMS | Part of a submission and its receipt. |
| `SubmissionSnapshot` | LMS | The submission record. |
| `SubmissionReceipt` | LMS | The receipt for a submission. |
| `AnchorRegion` | LMS | Where a stored comment points, part of the feedback record. |
| `FeedbackAnchor` | LMS | Part of a stored comment. |
| `Suggester` | LMS | The label a stored suggestion carries. EducateOS's evaluators and AI models are what it names, but the label is part of the feedback record's shape. |
| `FeedbackSource` | LMS | Whether a stored score or comment is the teacher's own or a suggestion; part of the record. |
| `FeedbackComment` | LMS | A comment stored in a feedback record, teacher's or suggested. |
| `CriterionId` | LMS | Part of a stored criterion score. Assessment CI's rubrics import it to name their criteria. |
| `CriterionScore` | LMS | A score stored in a feedback record, teacher's or suggested. |
| `FeedbackState` | LMS | Where a feedback record is in its draft, shared and final lifecycle. |
| `FeedbackRecord` | LMS | The feedback record. |
| `GradeScore` | LMS | An official or proposed score. |
| `RecordedGradeScore` | LMS | The recorded score a gradebook shows. |
| `GradeProposalDecline` | LMS | Part of a grade proposal. |
| `GradeProposalExpiry` | LMS | Part of a grade proposal. |
| `GradeProposal` | LMS | A proposed official grade waiting for a teacher. |
| `isPendingProposal` | LMS | A predicate on a grade proposal. |
| `LtiGradeSource` | LMS | The LTI provenance of an official grade version. |
| `OfficialLtiGradeVersion` | LMS | An official grade version from an LTI tool's score. |
| `OfficialGradeVersion` | LMS | A teacher-approved official grade version. |
| `ApprovedLtiGrade` | LMS | What recording an approved LTI score takes. |
| `AssessmentState` | LMS | Everything the record store holds for a district. |

### `digest.ts`: submission digests (all LMS)

| Export | Side | Reason |
| --- | --- | --- |
| `DigestedItem` | LMS | What a submission digest covers. |
| `canonicalItems` | LMS | The canonical order of a submission's items. |
| `submissionDigestBytes` | LMS | The bytes a submission digest is computed over. |
| `submissionDigest` | LMS | A submission's digest, which its receipt commits to. Assessment CI imports it to pin a run to the exact work. |
| `isSubmissionDigestOf` | LMS | Checks a digest, including those made before the rename. |
| `submissionIdFor` | LMS | A submission's deterministic ID. |

### `store.ts`, `queries.ts` and `durable-object-store.ts`: the record store (all LMS)

| Export | Side | Reason |
| --- | --- | --- |
| `StoredAssessment` | LMS | The stored records and their version. |
| `AssessmentRecordStore` | LMS | The record store. |
| `assertAssessmentInvariants` | LMS | The store's write invariants. |
| `InMemoryAssessmentRecordStore` | LMS | The in-memory record store. |
| `AssessmentRecordQueries` | LMS | The narrow reads code outside the LMS uses (ADR-0018). |
| `StudentSubmissionRecord` | LMS | A result of those reads. |
| `OfficialGradeVersionKey` | LMS | A key for those reads. |
| `assessmentRecordQueries` | LMS | Those reads over a record store. |
| `SqlValue` (`./durable-object-store`) | LMS | A value in the Durable Object store's SQL. |
| `DurableSqlStorage` (`./durable-object-store`) | LMS | The part of Durable Object SQL storage the store uses. Assessment CI and AI feedback import the type for their own stores. |
| `ASSESSMENT_RECORDS_TABLE` (`./durable-object-store`) | LMS | The records' table, unchanged. |
| `AssessmentRecordCorruptionError` (`./durable-object-store`) | LMS | Stored records that fail to parse. |
| `DurableObjectAssessmentRecordStore` (`./durable-object-store`) | LMS | The records' Durable Object SQLite store. |

### `receipt.ts`: signed receipts (all LMS)

| Export | Side | Reason |
| --- | --- | --- |
| `SignedSubmissionReceipt` | LMS | A district-signed submission receipt. |
| `signSubmissionReceipt` | LMS | Signs one. |
| `verifySubmissionReceipt` | LMS | Verifies one. |

### `assessment.ts`: the assignment, submission, feedback and grade service (all LMS)

| Export | Side | Reason |
| --- | --- | --- |
| `SubmittedRevision` | LMS | What a submission names. |
| `NewStarterMaterial` | LMS | What publishing starter material takes. |
| `NewComment` | LMS | What storing a comment takes. A suggestion arrives through it with `suggestedBy`, but what is written is the LMS's feedback record. |
| `NewCriterionScore` | LMS | What storing a criterion score takes, teacher's or suggested, for the same reason. |
| `NewOfficialGrade` | LMS | What recording an official grade takes. |
| `AssignmentView` | LMS | An assignment and its starter material. |
| `GradeOutcome` | LMS | An official grade or a proposal. |
| `AssessmentServiceOptions` | LMS | What the service is built from. |
| `AssessmentService` | LMS | The service that writes and reads every record above and is the official grade gate. EducateOS's evaluators write suggestions through it and its policy checks. |
| `receiptOf` | LMS | The receipt for a stored submission. |

### `gradebook.ts` and `gradebook-service.ts`: the gradebook (all LMS)

| Export | Side | Reason |
| --- | --- | --- |
| `GradebookGroupId`, `AssignmentGroup`, `GradeCutoff`, `GradeScale`, `DEFAULT_GRADE_SCALE`, `GradebookSettings`, `DEFAULT_GRADEBOOK_SETTINGS` | LMS | Gradebook settings. |
| `GradeMarker`, `GradeMarkerRecord` | LMS | Gradebook markers (excused, missing, late). |
| `GradebookColumn`, `GradebookCell`, `GroupTotal`, `GradebookTotals`, `GradebookRow`, `GradebookStudent`, `GradebookInput`, `ComputedGradebook` | LMS | The computed gradebook. |
| `gradebookAssignments`, `gradebookColumns`, `letterFor`, `computeGradebook`, `csvField`, `gradebookCsv` | LMS | Computing it from official grade versions. |
| `GradebookUpdate`, `StoredGradebook`, `GradebookStore`, `InMemoryGradebookStore`, `settingsConflict` | LMS | The gradebook store. |
| `GradebookView`, `StudentGradeSummary`, `GradebookSettingsInput`, `GradeMarkerInput`, `GradebookCsvExport`, `GradebookServiceOptions`, `GradebookService` | LMS | The gradebook service. |

### What stays in `@educateos/assessment`

Only `recordFormat`. Reading the package showed that everything else in it is a record, a record
shape or the service that writes the records. The code that produces evidence and suggestions,
rubric releases, criterion evidence, evaluators and AI feedback already lives in
`@educateos/assessment-ci` and `@educateos/assessment-ai`. Those packages write their suggestions
through `AssessmentService.scoreCriterion` and `addComment`, labelled with a `Suggester`, and import
the record types they share with the LMS from this package.

`@educateos/assessment` re-exports every name above for one release, each marked `@deprecated`
with a pointer here, for code outside this repository. Code in this repository imports from
`@educateos/lms-records` directly.
