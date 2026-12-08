// The product contracts as data. `contracts.json` is generated from
// `docs/educateos/product-contracts/schemas/` by `scripts/generate-lms-schemas.ts`; the documents
// there are the source of truth, and a test fails when this bundle is stale.
import bundle from "./contracts.json" with { type: "json" };

/** A product with an MCP contract (ADR-0018): CourseKeep, ClassCheck attendance, PlayTrek play. */
export type ProductName = "lms" | "attendance" | "play";

/** The products with an MCP contract, in a stable order. */
export const PRODUCTS: readonly ProductName[] = ["lms", "attendance", "play"];

/** A JSON Schema (draft 2020-12) document, as plain JSON. */
export type JsonSchema = Record<string, unknown>;

/** What a call does to the product's records: reads, saves a draft only its author sees, or changes them. */
export type ContractEffect = "read" | "draft" | "write";

/**
 * Whether a teacher approves the call before it takes effect: `never` (reads), `always`, or
 * `unless-drafts-allowed` (a draft runs at once only where the district has allowed drafts).
 */
export type TeacherApproval = "never" | "always" | "unless-drafts-allowed";

/** One tool in a product's MCP contract. */
export interface ContractTool {
  /** The MCP tool name. A product must list it under exactly this name. */
  readonly name: string;
  /** What the tool does, for people and models. A product may word its own description. */
  readonly description: string;
  /** The OAuth scope a token needs for this tool (`scopes.md`). */
  readonly scope: string;
  /** The ADR-0005 action the call is authorized as. */
  readonly action: string;
  /** What the call does to the product's records. */
  readonly effect: ContractEffect;
  /** True for a write that passes a governance gate (publishing to students). */
  readonly publishes?: boolean;
  /** Whether a teacher approves the call before it takes effect. */
  readonly teacherApproval: TeacherApproval;
  /**
   * The Workshop's `autoApprovable` verdict for the action (`write-gatekeeper` skill): whether a
   * user's auto-apply rule may submit it without asking. Null for reads, which are not actions.
   */
  readonly autoApprovable: boolean | null;
  /** True when the call reads or changes a student's data: service-account tokens are refused. */
  readonly studentData: boolean;
  /** The ADR-0005 resource the call targets. `proposed` marks a kind not yet in the vocabulary. */
  readonly resource: { readonly kind: string; readonly classification: string; readonly proposed?: boolean };
  /** True for reads: the listing's `readOnlyHint` must be true exactly for these. */
  readonly readOnly: boolean;
  /** The tool's input schema, as the product's `tools/list` must serve it. */
  readonly inputSchema: JsonSchema;
  /** The schema of an `ok` outcome's `value`. */
  readonly outputSchema: JsonSchema;
}

/** One product's MCP contract. */
export interface ProductContract {
  /** The contract document's name, such as `lms-mcp`. */
  readonly contract: string;
  /** The contract's semver version. */
  readonly version: string;
  /** The product it binds. */
  readonly product: ProductName;
  /** The scope that opens the MCP transport at all; each tool's own scope is needed as well. */
  readonly transportScope: string;
  /** The tools the conformance checks call by default: a read, and a read of student data. */
  readonly probes: { readonly read: string; readonly studentData: string };
  /** The tools, sorted by name. */
  readonly tools: readonly ContractTool[];
}

const data = bundle as unknown as { outcome: JsonSchema; products: Record<ProductName, ProductContract> };

/** The schema of every contract tool's `structuredContent`: the `ok` / `approval-required` / `error` envelope. */
export const OUTCOME_SCHEMA: JsonSchema = data.outcome;

/** The named product's MCP contract. */
export function productContract(product: ProductName): ProductContract {
  const contract = data.products[product];
  if (contract === undefined) throw new Error(`No MCP contract for product ${String(product)}`);
  return contract;
}
