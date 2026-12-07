// The built-in LMS's records (roadmap E01, ADR-0018): assignments bound to offerings, immutable
// digest-pinned submission snapshots with receipts, anchored feedback, grade proposals and the
// teacher-approved official grade gate, and the gradebook. Every operation is decided by the
// `@educateos/policy` engine. The README maps each export and why it belongs to the LMS.
export * from "./model.ts";
export * from "./digest.ts";
export * from "./store.ts";
// Narrow reads for code outside the LMS's own services (ADR-0018).
export * from "./queries.ts";
export * from "./receipt.ts";
export * from "./assessment.ts";
// The gradebook (SCHO-187): columns, totals and CSV computed from official grade versions only.
export * from "./gradebook.ts";
export * from "./gradebook-service.ts";
