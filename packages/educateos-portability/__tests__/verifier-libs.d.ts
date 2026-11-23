// Digital Bazaar's Data Integrity verifier, which ships no typings: only what the tests call, as
// the independent check of the district's `eddsa-rdfc-2022` proofs.
declare module "@digitalbazaar/data-integrity" {
  export class DataIntegrityProof {
    constructor(options: { cryptosuite: unknown });
  }
}

declare module "@digitalbazaar/eddsa-rdfc-2022-cryptosuite" {
  export const cryptosuite: unknown;
}

declare module "jsonld-signatures" {
  interface VerificationResult {
    verified: boolean;
    error?: unknown;
    results?: { error?: unknown }[];
  }
  const jsigs: {
    purposes: { AssertionProofPurpose: new () => unknown };
    verify(document: unknown, options: { suite: unknown; purpose: unknown; documentLoader: (url: string) => Promise<unknown> }): Promise<VerificationResult>;
  };
  export default jsigs;
}
