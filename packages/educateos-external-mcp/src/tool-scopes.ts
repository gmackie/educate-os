// Per-tool scopes for the district `/mcp` (docs/educateos/product-contracts/scopes.md). `mcp:tools`
// opens the transport and calls nothing; each tool needs the scope its product and effect name.
import type { OperationEffect } from "@educateos/contracts";
import type { SchoolTool } from "@educateos/policy";
import type { ToolProduct } from "./tool-products.ts";

/** The ADR-0017 levels: each includes the levels before it, so `lms:write` also opens draft and read tools. */
const LMS_LEVELS = ["lms:read", "lms:draft", "lms:write"] as const;

/**
 * The scopes any one of which lets a token call a tool of `product` with `effect`: `lms:read` for a
 * read, `lms:draft` for a draft, `lms:write` for anything else, or a level above. `lms` tools are
 * CourseKeep's (scopes.md). EducateOS defines no scopes of its own yet, so its tools and the
 * `lms-bridge` adapters stay under the ADR-0017 levels the district `/mcp` has always advertised.
 * A scope from another product's contract (`attendance:*`, `play:*`) never opens any of them.
 */
export function scopesOpening(product: ToolProduct, effect: OperationEffect): readonly string[] {
  const level = effect === "read" ? 0 : effect === "draft" ? 1 : 2;
  switch (product) {
    case "lms":
    case "educateos":
    case "lms-bridge":
      return LMS_LEVELS.slice(level);
  }
}

/**
 * A per-tool scope check for `createSchoolMcpApi`'s `toolScopes`, over a runner's `tools`
 * and their products. A tool's effect is its descriptor's, or `read`/`write` from `readOnly`. A
 * name that is not one of `tools` passes, so the runner answers it as no such tool.
 */
export function toolScopeCheck(tools: readonly SchoolTool[], productOf: (name: string) => ToolProduct): (tool: string, scopes: readonly string[]) => boolean {
  const opening = new Map(tools.map((tool) => [tool.name, scopesOpening(productOf(tool.name), tool.effect ?? (tool.readOnly ? "read" : "write"))]));
  return (tool, scopes) => {
    const needed = opening.get(tool);
    return needed === undefined || needed.some((scope) => scopes.includes(scope));
  };
}
