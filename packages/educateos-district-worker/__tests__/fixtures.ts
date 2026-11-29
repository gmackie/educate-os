// Fixtures shared by the workerd suite and its config.
import { NORTHFIELD } from "@educateos/fixtures";
import type { DistrictWorkerConfig } from "../src/config.ts";

/** The Access team domain the tests sign as: Northfield's trusted issuer. */
export const ACCESS_ISSUER = NORTHFIELD.district.trustedIssuers[0]!;
/** The district's own Access application audience, which the tests sign for by default. */
export const ACCESS_AUDIENCE = "test-district-aud";
/** The instance Workshop's Access application audience, which the district also accepts (SCHO-218). */
export const WORKSHOP_ACCESS_AUDIENCE = "test-workshop-aud";
/** `CF_ACCESS_AUD` as the tests deploy it: both audiences, with an empty and a blank entry to ignore. */
export const ACCESS_AUDIENCES = ` ${ACCESS_AUDIENCE},, ,${WORKSHOP_ACCESS_AUDIENCE} `;

/** The LTI Tool's origin, as the tests deploy it (SCHO-177): the host their requests name. */
export const LTI_TOOL_ORIGIN = "https://district.example";
/** The key device access tokens are MACed with in the tests (SCHO-261). */
export const DEVICE_TOKEN_SECRET = "test-device-token-secret-0123456789-abcdef";
/** The synthetic LMS the LTI tests register (SCHO-177). Not one of Northfield's trusted issuers. */
export const LMS_ISSUER = "https://lms.northfield.example";
/** The synthetic LMS's English 9 course (lti-tools.test.ts): its context ID and service URLs. */
export const LMS_CONTEXT_ID = "lms-course-eng9";
export const LMS_MEMBERSHIPS_URL = `${LMS_ISSUER}/api/lti/courses/9/names_and_roles`;
export const LMS_LINE_ITEMS_URL = `${LMS_ISSUER}/api/lti/courses/9/line_items`;
/** Its NRPS roster: Amara's account, which the tests link, and an account linked to nobody. */
export const LMS_MEMBERS = [
  { user_id: "lms-user-amara", roles: ["http://purl.imsglobal.org/vocab/lis/v2/membership#Learner"], status: "Active" },
  { user_id: "lms-user-stranger", roles: ["http://purl.imsglobal.org/vocab/lis/v2/membership#Instructor"] },
];
/**
 * Where a synthetic third-party tool of the district's LTI Platform publishes its keys (SCHO-179).
 * It publishes the synthetic LMS's public key, so the tests sign its client assertions with that.
 */
export const PLATFORM_TOOL_JWKS_URL = "https://quiz-tool.example/.well-known/jwks.json";

/** The district's synthetic OAuth authorization server for its MCP endpoint (SCHO-174), standing in for Nathan. */
export const MCP_ISSUER = "https://id.northfield.example";
/** The district's public origin as the MCP tests deploy it; the resource is `<origin>/mcp`. */
export const MCP_ORIGIN = "https://district.example";
/** The origin the district issues Comprehensive Learner Records from in the tests (ADR-0009). */
export const CLR_ORIGIN = "https://district.example";
/** The test issuing key's ID. */
export const CLR_KID = "test-clr-2026";

/** Each staff member's subject at {@link MCP_ISSUER}: a link of its own, beside their Access one. */
export const mcpSubject = (principalId: string) => `nathan-${principalId}`;

/** Northfield with an identity link at {@link MCP_ISSUER} for each staff member, after their Access link. */
const NORTHFIELD_WITH_MCP_LINKS = {
  ...NORTHFIELD,
  district: { ...NORTHFIELD.district, trustedIssuers: [...NORTHFIELD.district.trustedIssuers, MCP_ISSUER] },
  principals: NORTHFIELD.principals.map((p) => p.kind !== "staff" ? p : {
    ...p,
    externalIdentities: [...p.externalIdentities, { districtId: p.districtId, issuer: MCP_ISSUER, subject: mcpSubject(p.id) }],
  }),
};

/** Northfield as the district's seed, its records owned by the roster, funded for one synthetic model. */
export const TEST_CONFIG: DistrictWorkerConfig = {
  directory: NORTHFIELD_WITH_MCP_LINKS,
  workshopPolicy: {
    personalCreation: true,
    personalBlueprints: ["personal-notebook"],
    classBlueprints: [{ blueprintId: "english-authoring", offeringId: "off_nf-eng9-fall-p3" as never }],
    models: [{ provider: "cloudflare", modelId: "synthetic-model" }],
    connectors: [{ vendorId: "educateos", accountId: 7, resourceUrlPatterns: ["school://approved"], resources: ["SchoolTools"] }],
    teacherConnectors: [{ vendorId: "google", resourceUrlPatterns: ["https://classroom.googleapis.com/courses/:courseId"] }],
  },
  fundingPools: [{
    id: "fpl_courses" as never,
    name: "Course AI",
    purpose: "course",
    scope: { level: "district", districtId: NORTHFIELD.district.id },
    monthlyAllocationUsdNano: "100000000000" as never,
    allowedModels: [{ provider: "cloudflare", modelId: "synthetic-model" }],
  }],
  modelCatalog: [{ provider: "cloudflare", modelId: "synthetic-model", mode: "enabled" }],
  // SCHO-189: email through the (recorded) Email Service binding.
  email: { from: "educateos@northfield.example", fromName: "Northfield EducateOS", appUrl: "https://learn.northfield.example" },
  // SCHO-305: student posts are screened by the (fake) Hall Monitor the test object answers with.
  discussionScreening: { tenantId: "northfield", profileId: "discussion-posts", revision: "r1", costCenterId: "cc-discussions" },
  // SCHO-174: the organization MCP endpoint, for the synthetic issuer the test object trusts. It is a
  // generic issuer that mints none of the identity profile's claims, so the profile is off.
  mcp: { origin: MCP_ORIGIN, issuer: MCP_ISSUER, jwksUri: `${MCP_ISSUER}/jwks`, algorithms: ["ES256"], profile: false },
  // SCHO-326: the demo showcase, which the test Worker's DEMO_SHOWCASE var names too.
  demo: { showcase: "northfield" },
  // ADR-0009: Comprehensive Learner Records, signed with the test Worker's CLR_SIGNING_KEY.
  clr: { origin: CLR_ORIGIN, selfService: "eligible-learners" },
};

/** Where the test district reaches Hall Monitor; the test object answers it with the fake. */
export const HALL_MONITOR_URL = "https://hall-monitor.example";

/** The demo operator's token as the tests deploy it (SCHO-326): `DEMO_OPERATOR_TOKEN`. */
export const DEMO_OPERATOR_TOKEN = "test-demo-operator-token-0123456789-abcdef";

/** The point-in-time recovery routes' token as the tests deploy it (SCHO-373): `RECOVERY_TOKEN`. */
export const RECOVERY_TOKEN = "test-recovery-token-0123456789-abcdefghij";
