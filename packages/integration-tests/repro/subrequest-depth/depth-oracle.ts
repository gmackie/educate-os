// The repro's depth oracle (README.md, "Enforcing the limit"): answers each probe made by a call
// the repro enforces the limit on, saying whether the edge would have refused it.
//
// A probe is a Worker or Durable Object method that, before doing anything else, logs
// `repro.depth.probe <token>` and then POSTs `{token, label}` to http://depth-oracle.repro/probe.
// The log reaches the tail recorder, so the oracle finds the invocation that logged it among the
// events recorded so far, rebuilds the invocation tree with analyze.ts, and refuses the call when
// its edge depth, plus one for the router in front of the Workshop in production, exceeds the
// limit. The probe then throws the edge's own error. A refused invocation is remembered: on the
// edge it would never have been delivered, so no Durable Object's calls go out on its channels.

import { analyzeEvents, type Event } from "./analyze.ts";
import type { Handler } from "../../src/network-interceptor.ts";

/** One answered probe. */
export type Probe = {
  ts: number; label: string; inv: string | null; depth: number | null; autogateDepth: number | null;
  refused: boolean; note?: string;
};

const PROBE_WAIT_MS = 10_000;
const PROBE_POLL_MS = 20;

/** An oracle over `events` (the tail sink's growing list) that refuses calls deeper than `limit`. */
export function depthOracle(events: Event[], limit: number) {
  const refused = new Set<string>();
  const probes: Probe[] = [];

  async function answer(token: string, label: string): Promise<Probe> {
    const deadline = Date.now() + PROBE_WAIT_MS;
    for (;;) {
      const logged = events.find(e => e.type === "log" && e.message?.includes(token));
      if (logged) {
        const analysis = analyzeEvents(events, refused);
        const inv = analysis.invocations.get(logged.inv);
        // The caller's onset streams separately and may lag a little behind the callee's log.
        if (inv && (inv.parent || inv.info === "fetch" || Date.now() > deadline)) {
          const depth = inv.edge! + 1;
          const probe: Probe = {
            ts: Date.now(), label, inv: inv.inv, depth, autogateDepth: inv.autogate! + 1,
            refused: depth > limit, ...(inv.parent ? {} : { note: "caller not recorded" }),
          };
          if (probe.refused) refused.add(inv.inv);
          return probe;
        }
      }
      if (Date.now() > deadline) {
        return { ts: Date.now(), label, inv: null, depth: null, autogateDepth: null, refused: false,
          note: "probe log never arrived; allowed" };
      }
      await new Promise(resolve => setTimeout(resolve, PROBE_POLL_MS));
    }
  }

  const handler: Handler = async (url, method, _headers, request) => {
    if (url.host !== "depth-oracle.repro" || method !== "POST") return null;
    const { token, label } = await request.json() as { token: string; label: string };
    const probe = await answer(token, label);
    probes.push(probe);
    if (probe.refused) {
      console.log(`[depth-oracle] REFUSED ${label} at depth ${probe.depth} (limit ${limit})`);
    }
    return Response.json({ refuse: probe.refused, depth: probe.depth });
  };

  return { handler, probes, refused };
}
