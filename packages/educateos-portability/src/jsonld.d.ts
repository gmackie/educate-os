// The part of Digital Bazaar's `jsonld` (which ships no typings) that `data-integrity.ts` uses, from
// its prebuilt bundle: RDF Dataset Canonicalization of a JSON-LD document to N-Quads.
declare module "jsonld/dist/jsonld.esm.min.js" {
  /** A document a loader resolved, as `jsonld` takes it. */
  interface RemoteDocument {
    contextUrl: string | null;
    documentUrl: string;
    document: unknown;
  }

  /** `canonize`'s options, as `data-integrity.ts` sets them. */
  interface CanonizeOptions {
    algorithm: "RDFC-1.0";
    format: "application/n-quads";
    documentLoader: (url: string) => Promise<RemoteDocument>;
    /** Fail on any term or value that would be dropped, instead of dropping it. */
    safe: boolean;
  }

  const jsonld: {
    /** The canonical N-Quads of `input`'s RDF dataset. */
    canonize(input: object, options: CanonizeOptions): Promise<string>;
  };
  export default jsonld;
}
