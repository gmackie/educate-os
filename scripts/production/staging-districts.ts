// The staging district (ADR-0017): one install of the district Worker at `staging.educateos.io`,
// deployed like a demo district (its own Worker, Durable Object, Access application and ForgeGraph
// app `educateos-staging`, stage `staging`), for end-to-end tests of the district's `/mcp` signed in
// through staging Nathan (`nathan-stg.gmac.io`). It holds test data only: no showcase, marketplace,
// course library or product analytics. Its `DISTRICT_CONFIG` comes from
// packages/educateos-district-worker/scripts/staging-district-config.ts. See
// docs/educateos/runbooks/staging-district.md.

import type { DemoDistrictDeployment } from "./production-config.ts";
import { AI_DEMO_URL } from "./demo-districts.ts";

/** The owner's account, which holds the educateos.io zone and staging Nathan's Worker. */
const OWNER_ACCOUNT = "c07a7e704db1808e1fff91bed2b1cd49";

/** Staging Nathan's identity Worker, in {@link OWNER_ACCOUNT}. */
export const STAGING_NATHAN_SERVICE = "nathan-stg-auth";

/** The staging district's application in staging Nathan, which owns its `/mcp` resource. */
export const STAGING_NATHAN_APPLICATION = "educateos-staging";

/** The staging districts, in the order they were first deployed. */
export const STAGING_DISTRICT_DEPLOYMENTS: readonly DemoDistrictDeployment[] = [{
  slug: "staging",
  accountId: OWNER_ACCOUNT,
  hostname: "staging.educateos.io",
  oneOrigin: { enabled: true, aiDemoUrl: AI_DEMO_URL },
  browserNathan: { service: "nathan-educateos-stg-auth", applicationId: "educateos", clientId: "educateos-web-staging" },
  nathanBinding: { service: STAGING_NATHAN_SERVICE, applicationId: STAGING_NATHAN_APPLICATION },
}];
