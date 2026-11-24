// Streaming tail consumer for the subrequest depth repro (../README.md).
//
// Each Onset carries `spanContext.spanId`, the span in the caller that the invocation was made
// under, so the Node side can rebuild the whole tree of invocations. Events are slimmed (no
// headers, log messages truncated) and posted to the repro's sink as they come: a WebSocket session
// or a Durable Object call that holds a session open may outlive the run.

// Plain JavaScript, so scripts/tsconfig.json (Node types) leaves this Worker alone.

const SINK = "http://tail-sink.repro/events";
const LOG_LIMIT = 600;

// Attribute values may be bigints, which JSON.stringify refuses. A throw here would end this
// invocation's stream, so nothing in this file may throw.
const json = value =>
  JSON.stringify(value, (_key, v) => typeof v === "bigint" ? v.toString() : v);

function slim(e) {
  const ev = e.event;
  const base = {
    inv: e.invocationId, trace: e.spanContext.traceId, span: e.spanContext.spanId ?? null,
    ts: new Date(e.timestamp).getTime(), seq: e.sequence, type: ev.type,
  };
  switch (ev.type) {
    case "onset": {
      const info = ev.info;
      return { ...base, spanId: ev.spanId, script: ev.scriptName ?? null, entrypoint: ev.entrypoint ?? null,
        doId: ev.durableObjectId ?? null, info: info.type, url: info.url ?? null,
        attributes: ev.attributes ?? null };
    }
    case "spanOpen":
      return { ...base, spanId: ev.spanId, name: ev.name };
    case "attributes":
      return { ...base, attributes: ev.info };
    case "log": {
      let message = json(ev.message) ?? "";
      if (message.length > LOG_LIMIT) message = message.slice(0, LOG_LIMIT) + "...";
      return { ...base, level: ev.level, message };
    }
    case "exception":
      return { ...base, name: ev.name, message: String(ev.message).slice(0, LOG_LIMIT) };
    case "outcome":
      return { ...base, outcome: ev.outcome, wallTime: ev.wallTime };
    case "return":
    case "spanClose":
      return base;
    case "streamDiagnostic":
      return { ...base, diagnostic: ev.diagnostic };
    default:
      return null;
  }
}

export default {
  tailStream(first) {
    const events = [];
    const add = e => {
      try {
        const s = slim(e);
        if (s) events.push(s);
      } catch (error) {
        events.push({ inv: e.invocationId, type: "recorderError", message: String(error) });
      }
    };
    add(first);
    return async e => {
      add(e);
      if (events.length === 0) return;
      try {
        await fetch(SINK, { method: "POST", body: json(events.splice(0)) });
      } catch {
        // The sink is gone (the run is ending).
      }
    };
  },
};
