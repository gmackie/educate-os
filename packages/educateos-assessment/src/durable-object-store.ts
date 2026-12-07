// The LMS's Durable Object record store moved to `@educateos/lms-records/durable-object-store`
// (ADR-0018, #545). These re-exports keep this entry point working for one release, for code
// outside this repository.
export {
  /** @deprecated Moved to `@educateos/lms-records/durable-object-store`. */
  type SqlValue,
  /** @deprecated Moved to `@educateos/lms-records/durable-object-store`. */
  type DurableSqlStorage,
  /** @deprecated Moved to `@educateos/lms-records/durable-object-store`. */
  ASSESSMENT_RECORDS_TABLE,
  /** @deprecated Moved to `@educateos/lms-records/durable-object-store`. */
  AssessmentRecordCorruptionError,
  /** @deprecated Moved to `@educateos/lms-records/durable-object-store`. */
  DurableObjectAssessmentRecordStore,
} from "@educateos/lms-records/durable-object-store";
