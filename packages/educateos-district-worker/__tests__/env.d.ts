/// <reference types="@cloudflare/vitest-plugin/types" />

// The workerd suite's own bindings, declared in `vitest.config.ts`. The pool types `env` as
// `Cloudflare.Env`, so they are declared by augmenting that.

declare namespace Cloudflare {
  interface Env {
    WORKSHOP_POLICY: Service<import("../src/worker.ts").DistrictWorkshopCapabilityPolicy>;
    /** Test-only fixture writer, unavailable to the production district or students. */
    TEST_WORKSHOP_RELEASES: Service<import("./worker.ts").TestWorkshopReleases>;
    /** The district objects, so a test can restart one. */
    DISTRICT: DurableObjectNamespace<import("./worker.ts").DistrictObject>;
    /** The guard entrypoint, over a real service binding. */
    GUARD: Service<import("../src/worker.ts").DistrictGuardDirectory>;
    /** The school tools entrypoint, over a real service binding. */
    TOOLS: Service<import("../src/worker.ts").DistrictSchoolTools>;
    /** The Workshop's principal resolver entrypoint, over a real service binding (SCHO-259). */
    XAPI_ROSTER: Service<import("../src/worker.ts").DistrictXapiRoster>;
    PRINCIPALS: Service<import("../src/worker.ts").DistrictPrincipalResolver>;
    /** The private half of this run's Access key, as a JWK. */
    TEST_ACCESS_PRIVATE_JWK: string;
    /** The public half of this run's Access key, as a JWK. */
    TEST_ACCESS_PUBLIC_JWK: string;
    /** The private half of the synthetic LMS's signing key, as a JWK (SCHO-177). */
    TEST_PLATFORM_PRIVATE_JWK: string;
    /** The public half of the synthetic LMS's signing key, as a JWK (SCHO-177). */
    TEST_PLATFORM_PUBLIC_JWK: string;
    /** The private half of this run's marketplace release key, as a JWK (SCHO-209). `MARKETPLACE_TRUST` pins its public half. */
    TEST_MARKETPLACE_RELEASE_JWK: string;
    /** The private half of the synthetic MCP authorization server's key, as a JWK (SCHO-174). */
    TEST_MCP_ISSUER_PRIVATE_JWK: string;
    /** The public half of the synthetic MCP authorization server's key, as a JWK (SCHO-174). */
    TEST_MCP_ISSUER_PUBLIC_JWK: string;
    /** Riverbend's district object, as its demo Worker runs it (SCHO-326). */
    RIVERBEND: DurableObjectNamespace<import("./worker.ts").RiverbendDistrictObject>;
    /** Riverbend's district object with no `DEMO_OPERATOR_TOKEN` (SCHO-326). */
    RIVERBEND_WITHOUT_TOKEN: DurableObjectNamespace<import("./worker.ts").RiverbendWithoutTokenDistrictObject>;
    /** Northfield's district object with `DISTRICT_CONFIG.clr` but no `CLR_SIGNING_KEY` (ADR-0009). */
    WITHOUT_CLR_KEY: DurableObjectNamespace<import("./worker.ts").WithoutClrKeyDistrictObject>;
  }
}
