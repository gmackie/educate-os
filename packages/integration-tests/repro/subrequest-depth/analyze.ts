#!/usr/bin/env node
// Rebuilds the invocation tree the repro recorded (out/events.json) and the loop depth each call
// would carry on the edge. See README.md.
//
//   node packages/integration-tests/repro/subrequest-depth/analyze.ts [out/events.json] [--all]
//
// Three depths per invocation, each counting Worker/Durable Object invocations from the root
// request (1 = the root, which in production sits behind the router, one hop more):
//
// - causal: the caller is the invocation whose code made the call (its span is the onset's parent
//   span). This is what local workerd's tracing shows.
// - edge: the call spends the loop counter of the channel it went out on. A stateless Worker has
//   one incoming request, so that is its own. A Durable Object hands every call the I/O channels of
//   its most recently delivered request that is still alive (workerd io-context.h,
//   getIncomingRequestForIoChannels; IoContext::IncomingRequest::delivered adds to the front),
//   whichever request's code makes the call. So a call's edge depth is one more than the edge depth
//   of that request.
// - autogate: the same under workerd's IO_CHANNELS_FROM_RUNNING_REQUEST autogate (workerd
//   d0be81eb, 2026-11-18): the newest request that has not yet returned, else the newest alive.
//
// "Alive" runs from an invocation's onset to its outcome event: an actor's newest request is only
// destroyed once a newer one is delivered, which is the outcome. "Running" ends when the call ends,
// which for JS RPC is when the caller releases it, so a call that returned a stub (the session's
// Overseer.open()) runs until the stub is disposed. The tail stream does not show that release, so
// this takes the later of the return event and the invocation's last span event (work still
// running in its async context, as the agent turn runs in open()'s). Ties in time are broken by the
// order events reached the sink.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

type Event = {
  inv: string; trace: string; span: string | null; ts: number; seq: number; type: string;
  spanId?: string; name?: string; entrypoint?: string | null; doId?: string | null; info?: string;
  attributes?: { name: string; value: unknown }[] | null; message?: string;
};

type Invocation = {
  inv: string; order: number; rootSpan: string; tailOf?: Invocation; start: number; end: number; returned: number;
  callEnd: number; lastSpan: number; parentSpan: string | null; entrypoint: string | null; doId: string | null; info: string;
  method: string | null; synthetic?: boolean; parent?: Invocation; causal?: number; edge?: number; autogate?: number;
  edgeVia?: Invocation; autogateVia?: Invocation;
};

export type { Event, Invocation };

/** Edge-depth analysis of recorded tail events. */
export type Analysis = {
  invocations: Map<string, Invocation>;
  ordered: Invocation[];
  label(inv: Invocation): string;
};

/**
 * Rebuilds the invocation tree of `events` and every invocation's depths. Invocations named in
 * `refused` were refused by the emulated limit (depth-oracle.ts): on the edge they are never
 * delivered, so no Durable Object's calls go out on their channels.
 */
export function analyzeEvents(events: Event[], refused: ReadonlySet<string> = new Set()): Analysis {
  // --- Invocations, and which invocation owns each span. ---
  const invocations = new Map<string, Invocation>();
  const spanOwner = new Map<string, Invocation>();
  events.forEach((e, order) => {
    if (e.type === "onset") {
      const inv: Invocation = {
        inv: e.inv, order, rootSpan: e.spanId!, start: e.ts, end: Infinity, returned: Infinity, callEnd: Infinity, lastSpan: -Infinity,
        parentSpan: e.span,
        entrypoint: e.entrypoint ?? null, doId: e.doId ?? null, info: e.info ?? "?", method: null,
      };
      invocations.set(e.inv, inv);
      spanOwner.set(e.spanId!, inv);
    }
  });
  for (const e of events) {
    const inv = invocations.get(e.inv);
    if (!inv) continue;
    if (e.type === "spanOpen" || e.type === "spanClose") inv.lastSpan = Math.max(inv.lastSpan, e.ts);
    if (e.type === "spanOpen") spanOwner.set(e.spanId!, inv);
    // The invocation's own method is on its root span; other spans' are calls it makes.
    if (e.type === "attributes" && e.span === inv.rootSpan && inv.method === null) {
      const method = e.attributes?.find(a => a.name === "jsrpc.method")?.value;
      if (typeof method === "string") inv.method = method;
    }
    if (e.type === "return") inv.returned = Math.min(inv.returned, e.ts);
    if (e.type === "outcome") inv.end = e.ts;
  }
  for (const inv of invocations.values()) {
    if (inv.returned === Infinity) inv.returned = inv.end;
    inv.callEnd = Math.max(inv.returned === Infinity ? -Infinity : inv.returned, inv.lastSpan);
    if (inv.callEnd === -Infinity) inv.callEnd = inv.end;
    inv.parent = inv.parentSpan ? spanOwner.get(inv.parentSpan) : undefined;
  }

  // A tail invocation starts a trace of its own, but the runtime invokes it for the invocation it
  // reports, as one more stage of that invocation (workerd d0be81eb's message: "a Dynamic Worker whose
  // tail worker reports back to the actor"). Its caller is the Dynamic Worker invocation that ended
  // just before it. Local workerd sometimes drops a Dynamic Worker's own stream while still running
  // its tail; such a run is put back as a synthetic invocation, called by the same invocation as the
  // previous run (the agent turn).
  const TAIL_GAP_MS = 500;
  const dynamicWorkers = [...invocations.values()]
      .filter(inv => inv.entrypoint === null && inv.info === "jsrpc" && inv.parent?.entrypoint === "OverseerDurableObject");
  const tails = [...invocations.values()].filter(inv => inv.info === "trace" && !inv.parent)
      .toSorted((a, b) => a.start - b.start || a.order - b.order);
  for (const inv of tails) {
    const recorded = dynamicWorkers.filter(d => d.end <= inv.start).toSorted((a, b) => b.end - a.end || b.order - a.order);
    let traced = recorded[0];
    if (traced && inv.start - traced.end > TAIL_GAP_MS) {
      const previous = traced;
      traced = {
        ...previous, inv: `synthetic-${inv.inv}`, order: inv.order - 0.5, rootSpan: `synthetic-${inv.inv}`,
        start: inv.start - 1, end: inv.start, returned: inv.start, callEnd: inv.start, lastSpan: inv.start,
        method: "run", synthetic: true, edge: undefined, causal: undefined, autogate: undefined,
        edgeVia: undefined, autogateVia: undefined,
      };
      invocations.set(traced.inv, traced);
      dynamicWorkers.push(traced);
    }
    if (traced) inv.parent = inv.tailOf = traced;
  }

  const label = (inv: Invocation) => {
    const who = inv.entrypoint ?? (inv.info === "fetch" ? "fetch" : inv.parent?.entrypoint === "OverseerDurableObject" ? "DynamicWorker" : "?");
    const what = inv.method ?? (inv.info === "jsrpc" ? "" : inv.info);
    return (what ? `${who}.${what}` : who) + (inv.synthetic ? " (unrecorded, inferred)" : "");
  };
  // --- The request whose I/O channels a call made at `ts` from `caller` goes out on. ---
  const actorKey = (inv: Invocation) => `${inv.entrypoint}:${inv.doId}`;
  const byActor = new Map<string, Invocation[]>();
  for (const inv of invocations.values()) {
    if (!inv.doId || refused.has(inv.inv)) continue;
    const list = byActor.get(actorKey(inv)) ?? [];
    list.push(inv);
    byActor.set(actorKey(inv), list);
  }
  const before = (a: Invocation, ts: number, order: number) => a.start < ts || (a.start === ts && a.order < order);
  function channelRequest(caller: Invocation, call: Invocation, autogate: boolean): Invocation {
    // A tail stage runs on the channels of the invocation it reports.
    if (!caller.doId || call.tailOf) return caller;
    const alive = byActor.get(actorKey(caller))!
        .filter(r => before(r, call.start, call.order) && r.end >= call.start)
        .toSorted((a, b) => b.start - a.start || b.order - a.order);
    if (alive.length === 0) return caller;
    if (!autogate) return alive[0];
    return alive.find(r => r.callEnd >= call.start) ?? alive[0];
  }

  // --- Depths. Events reach the sink a little out of order, so each is computed on demand. ---
  const ordered = [...invocations.values()].toSorted((a, b) => a.start - b.start || a.order - b.order);
  function depths(inv: Invocation): void {
    if (inv.edge !== undefined) return;
    if (!inv.parent) {
      inv.causal = inv.edge = inv.autogate = 1;
      return;
    }
    inv.edgeVia = channelRequest(inv.parent, inv, false);
    inv.autogateVia = channelRequest(inv.parent, inv, true);
    for (const dep of [inv.parent, inv.edgeVia, inv.autogateVia]) depths(dep);
    inv.causal = inv.parent.causal! + 1;
    inv.edge = inv.edgeVia.edge! + 1;
    inv.autogate = inv.autogateVia.autogate! + 1;
  }
  ordered.forEach(depths);
  return { invocations, ordered, label };
}

function main() {
  const args = process.argv.slice(2);
  const showAll = args.includes("--all");
  const file = args.find(a => !a.startsWith("--")) ??
      join(dirname(fileURLToPath(import.meta.url)), "out", "events.json");
  const { marks, events, refused = [] } = JSON.parse(readFileSync(file, "utf8")) as
      { marks: { name: string; ts: number }[]; events: Event[]; refused?: string[] };
  const t0 = marks.find(m => m.name === "turn.start")?.ts ?? events[0]?.ts ?? 0;
  const at = (ts: number) => `${((ts - t0) / 1000).toFixed(2).padStart(7)}s`;
  const refusedSet = new Set(refused);

  const { invocations, ordered, label: plainLabel } = analyzeEvents(events, refusedSet);
  const label = (inv: Invocation) => plainLabel(inv) + (refusedSet.has(inv.inv) ? " [REFUSED]" : "");
  // --- Report. ---
  const INTERESTING = /assertWorkshopStanding|principalStanding|authorizeCapability|watchSessionStanding|\.open$|\.run$|deliverCodeModeTrace|CodeModeTailLoopback|alarm|fetch$/;
  console.log(`${invocations.size} invocations, ${events.length} events; times from turn.start`);
  for (const m of marks) console.log(`  mark ${m.name} at ${at(m.ts)}`);
  console.log("\n   time    causal  edge  autogate  invocation  <- caller  [edge channel taken from]");
  for (const inv of ordered) {
    if (!showAll && !INTERESTING.test(label(inv))) continue;
    const via = inv.edgeVia && inv.edgeVia !== inv.parent ? `  [${label(inv.edgeVia)} @${at(inv.edgeVia.start).trim()}]` : "";
    const caller = inv.parent ? `${label(inv.parent)}@${at(inv.parent.start).trim()}` : "(root)";
    console.log(`${at(inv.start)}  ${String(inv.causal).padStart(5)} ${String(inv.edge).padStart(5)} ${String(inv.autogate).padStart(8)}   ${label(inv)}  <- ${caller}${via}`);
  }

  // The edge chain behind the deepest standing check: each hop, and the request it borrowed.
  const checks = ordered.filter(inv => /principalStanding|assertWorkshopStanding/.test(label(inv)));
  const deepest = checks.toSorted((a, b) => b.edge! - a.edge!)[0];
  if (deepest) {
    console.log(`\nEdge chain of the deepest standing check (${label(deepest)} at ${at(deepest.start).trim()}, edge depth ${deepest.edge}, causal ${deepest.causal}):`);
    const chain: string[] = [];
    for (let inv: Invocation | undefined = deepest; inv; inv = inv.edgeVia) {
      const borrowed = inv.edgeVia && inv.edgeVia !== inv.parent
          ? ` (called from ${label(inv.parent!)}, on the channels of ${label(inv.edgeVia)} delivered at ${at(inv.edgeVia.start).trim()})` : "";
      chain.push(`  ${String(inv.edge).padStart(3)}  ${at(inv.start).trim().padStart(8)}  ${label(inv)}${borrowed}`);
      if (!inv.parent) break;
    }
    console.log(chain.join("\n"));
  }

  // Per code run: how deep the Dynamic Worker's run() starts.
  const runs = ordered.filter(inv => inv.entrypoint === null && inv.method === "run" && inv.parent?.entrypoint === "OverseerDurableObject");
  if (runs.length) {
    console.log("\nCode runs (DynamicWorker.run): edge / autogate / causal depth at start");
    runs.forEach((inv, i) => console.log(`  step ${String(i + 1).padStart(2)} ${at(inv.start)}  edge ${inv.edge}  autogate ${inv.autogate}  causal ${inv.causal}${inv.synthetic ? "  (inferred from its tail)" : ""}`));
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
