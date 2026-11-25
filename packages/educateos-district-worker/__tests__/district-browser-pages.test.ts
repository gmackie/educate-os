import { describe, expect, it } from "vitest";
import worker from "../src/worker.ts";
import { TEST_CONFIG } from "./fixtures.ts";

const origin = "https://district.example";
function pageRequest(path: string, method: string, headers?: HeadersInit) {
  const district = {
    hasBrowserSession: async (req: Request) => req.headers.has("cookie"),
    authenticate: async (req: Request) => req.headers.has("cf-access-jwt-assertion") ? { principalId: "prn_operator" } : null,
    fetch: async (req: Request) => Response.json({ path: new URL(req.url).pathname, query: new URL(req.url).search, method: req.method }),
  };
  const asset = new Response(method === "HEAD" ? null : "<html><head></head><body></body></html>", {
    headers: { "content-type": "text/html", etag: "old" },
  });
  const bindings = { DISTRICT_CONFIG: JSON.stringify(TEST_CONFIG), DISTRICT_BROWSER_ORIGIN: origin, ASSETS: { fetch: async () => asset } };
  const context = { exports: { DistrictObject: { getByName: () => district } } };
  return worker.fetch(new Request(origin + path, { method, headers }), bindings as Cloudflare.Env, context as ExecutionContext<Cloudflare.Exports>);
}

describe("district browser pages", () => {
  it("preserves the teacher destination and the operator's original administration login", async () => {
    const anonymous = await pageRequest("/teach/", "GET");
    expect(anonymous.status).toBe(303);
    expect(new URL(anonymous.headers.get("location")!).searchParams.get("next")).toBe("/teach/");
    const admin = await pageRequest("/admin/", "GET", { "cf-access-jwt-assertion": "verified-by-district" });
    expect(admin.status).toBe(200);
    const html = await admin.text();
    expect(html).toContain('name="educateos-access-api"');
    expect(html).not.toContain("educateos-logout");
  });
  it("uses the operator's Access-protected path for API calls from the console", async () => {
    const path = "/admin/api/me?view=summary";
    const assertion = { "cf-access-jwt-assertion": "verified-by-district" };
    const get = await pageRequest(path, "GET", assertion);
    expect(await get.json()).toEqual({ path: "/api/me", query: "?view=summary", method: "GET" });
    expect((await pageRequest(path, "GET")).status).toBe(401);
    expect((await pageRequest(path, "POST", { ...assertion, origin: "https://elsewhere.example" })).status).toBe(403);
    const post = await pageRequest("/admin/api/admin/config/plan", "POST", { ...assertion, origin });
    expect(await post.json()).toEqual({ path: "/api/admin/config/plan", query: "", method: "POST" });
  });
  it("serves GET and bodyless HEAD privately for a verified district session", async () => {
    const headers = { cookie: "__Host-educateos-session=" + "x".repeat(43) };
    const get = await pageRequest("/teach/", "GET", headers);
    expect(await get.text()).toContain('name="educateos-logout"');
    const head = await pageRequest("/teach/", "HEAD", headers);
    expect(head.status).toBe(200);
    expect(head.headers.get("cache-control")).toContain("no-store");
    expect(head.headers.has("etag")).toBe(false);
    expect(await head.text()).toBe("");
  });
});
