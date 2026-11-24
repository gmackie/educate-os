// EducateOS district API client (SCHO-95): typed calls over fetch, by route name, against the same
// Zod route table the district app validates requests with.
export * from "./client.ts";
// Phone pairing's browser side (SCHO-260), at /api/pair beside the route table.
export * from "./pairing.ts";
// The LTI Platform's signed-in routes (SCHO-179), at /api/lti/* beside the route table.
export * from "./ltiPlatform.ts";
