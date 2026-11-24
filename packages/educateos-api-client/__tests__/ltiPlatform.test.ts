// The LTI Platform client (SCHO-179) against a scripted district Worker that answers as
// `/api/lti/*` does: the paths and bodies it sends, the answers it accepts, and its refusals.
import { describe, expect, it } from "vitest";
import { createLtiPlatformClient } from "../src/index.ts";

const ORIGIN = "https://northfield.educateos.io";
const LOGIN = "https://tool.example/lti/login?iss=https%3A%2F%2Fnorthfield.educateos.io&login_hint=tkt_1";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const SCORE = {
  approvalId: "apr_score1",
  digest: "d".repeat(64),
  toolName: "Geometry Lab",
  offeringId: "off_math",
  lineItem: { id: "pli_1", label: "Triangles", scoreMaximum: 10 },
  studentId: "prn_amara",
  studentName: "Amara Okafor",
  scoreGiven: 8,
  scoreMaximum: 10,
  timestamp: "2026-11-20T10:00:00.000Z",
  queuedAt: "2026-11-20T10:00:01.000Z",
  expiresAt: "2026-12-20T10:00:01.000Z",
};

/** A client whose district answers with `answer`, recording each request. */
const scripted = (answer: (request: Request) => Response | Promise<Response>) => {
  const seen: { method: string; path: string; body: string; type: string | null; redirect: RequestRedirect }[] = [];
  const client = createLtiPlatformClient({
    baseUrl: ORIGIN,
    fetch: async (request) => {
      seen.push({ method: request.method, path: new URL(request.url).pathname, body: await request.clone().text(), type: request.headers.get("content-type"), redirect: request.redirect });
      return answer(request);
    },
  });
  return { client, seen };
};

describe("the LTI Platform client", () => {
  it("lists a class's tools, starts a launch and decides scores at the Worker's paths, every POST as JSON", async () => {
    const { client, seen } = scripted((request) => {
      const path = new URL(request.url).pathname;
      if (path.endsWith("/platform-tools")) return json([{ deploymentId: "pdp_1", toolId: "ptl_1", name: "Geometry Lab" }]);
      if (path === "/api/lti/platform-launches") return json({ loginUrl: LOGIN, expiresAt: "2026-11-20T10:05:00.000Z" });
      if (path === "/api/lti/platform-scores") return json({ scores: [SCORE] });
      if (path.endsWith("/approve")) return json({ status: "applied" });
      return json({ status: "declined" });
    });
    expect(await client.offeringTools("off_math")).toStrictEqual([{ deploymentId: "pdp_1", toolId: "ptl_1", name: "Geometry Lab" }]);
    expect((await client.startLaunch({ deploymentId: "pdp_1", offeringId: "off_math" })).loginUrl).toBe(LOGIN);
    expect(await client.pendingScores()).toStrictEqual([SCORE]);
    expect(await client.approveScore("apr_score1", SCORE.digest)).toStrictEqual({ status: "applied" });
    expect(await client.declineScore("apr_score1", "Retake scheduled.")).toStrictEqual({ status: "declined" });
    expect(seen.map(({ method, path, body }) => `${method} ${path} ${body}`)).toStrictEqual([
      "GET /api/lti/offerings/off_math/platform-tools ",
      `POST /api/lti/platform-launches {"deploymentId":"pdp_1","offeringId":"off_math"}`,
      "GET /api/lti/platform-scores ",
      `POST /api/lti/platform-scores/apr_score1/approve {"digest":"${SCORE.digest}"}`,
      `POST /api/lti/platform-scores/apr_score1/decline {"reason":"Retake scheduled."}`,
    ]);
    expect(seen.filter((request) => request.method === "POST").every((request) => request.type === "application/json")).toBe(true);
    expect(seen.every((request) => request.redirect === "manual")).toBe(true);
  });

  it("refuses a login URL that is not a web address", async () => {
    const { client } = scripted(() => json({ loginUrl: "javascript:alert(1)" }));
    await expect(client.startLaunch({ deploymentId: "pdp_1", offeringId: "off_math" })).rejects.toMatchObject({ code: "unavailable" });
  });

  it("rejects with the district's error, or the one its status stands for", async () => {
    const district = scripted(() => json({ code: "forbidden", message: "Not enrolled." }, 403));
    await expect(district.client.offeringTools("off_math")).rejects.toMatchObject({ name: "DistrictApiError", code: "forbidden" });
    const noPlatform = scripted(() => new Response("Not found", { status: 404 }));
    await expect(noPlatform.client.offeringTools("off_math")).rejects.toMatchObject({ code: "not-found", status: 404 });
    const signedOut = scripted(() => new Response(null, { status: 302, headers: { location: "https://access.example/login" } }));
    await expect(signedOut.client.pendingScores()).rejects.toMatchObject({ code: "unauthenticated" });
  });
});
