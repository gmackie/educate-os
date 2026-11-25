# Subrequest depth repro

A local, deterministic recording of one J4-like teacher turn in a school-mode Workshop, used to
trace the production failure "Subrequest depth limit exceeded. This request looped back into the
Workers runtime too many times" in `UserDurableObject.assertWorkshopStanding`
(`principal.standing.failed`). It is not a test: `pnpm test` never runs it.

Local workerd has no loop counter (that check exists only on Cloudflare's edge). The harness
records every invocation and its caller through a streaming tail consumer, `analyze.ts` replays the
edge's rule for which request a Durable Object's calls are charged to, and the repro enforces the
limit itself from that (see "Enforcing the limit").

## Run

```sh
packages/integration-tests/repro/subrequest-depth/run.sh            # build, record, analyze (~3 min)
packages/integration-tests/repro/subrequest-depth/run.sh --no-build # reuse the last build
REPRO_DEPTH_LIMIT=16 packages/integration-tests/repro/subrequest-depth/run.sh  # several restarts
node packages/integration-tests/repro/subrequest-depth/analyze.ts --all  # every invocation
```

`--no-build` reuses the Workshop the last build produced (`workshop-backend/.wrangler/validate`, a
copy of its source), so after changing workshop-backend's source, for example to compare it with
`main`, run with the build.

`REPRO_STEPS` (13), `REPRO_STEP_DELAY_MS` (4500) and `REPRO_REOPEN_AT_MS` (53000; 0 for no reopen)
shape the turn. `REPRO_DEPTH_LIMIT` (32; 0 records depths without enforcing) sets the limit.
Output goes to `out/` (ignored): `events.json` (tail events, marks and refused invocations),
`model-requests.json` and `summary.json` (outcome, wall time, restarts, resumes, refusals, and
reads that ran twice; also printed as `SUMMARY`).

## Enforcing the limit

`depth-oracle.ts` runs in the test's Node process. Each enforced call starts with a probe: it logs
`repro.depth.probe <token>`, then POSTs the token to `http://depth-oracle.repro/probe`. The oracle
finds the invocation that logged it in the tail events recorded so far, computes its edge depth
with `analyze.ts`, and answers "refuse" when that depth plus one (the router) exceeds
`REPRO_DEPTH_LIMIT`. The probe then throws the edge's exact error, "Subrequest depth limit
exceeded. This request looped back into the Workers runtime too many times. ...". A refused
invocation counts as never delivered, so no object's later calls go out on its channels.

Enforced calls: the fake district's `FakeDistrictObject.principalStanding` and
`authorizeCapability` and `DistrictPrincipalResolver.resolveAccessSignIn`; and, through
`instrumentation.patch` (gated on a `REPRO_DEPTH_ORACLE` var), the Overseer's
`startGatekeeperSession` (the SCHOOL loopback) and `deliverCodeModeTrace` (the tail loopback), and
the test gatekeeper's `readValue`. Other hops (Dynamic Worker, user object, the agent's model
requests, which are outbound fetches) are not refused; `analyze.ts` still shows their depth.

The scripted model answers by the conversation's state (the number of tool results in the
request), so a turn resumed after a restart that asks for a step again gets the same answer.

## What runs

- The real `workshop-backend` and the fixture gatekeeper (`fixtures/gatekeeper-test`) under the
  integration harness, in school mode: `REQUIRE_WORKSHOP_CAPABILITY_POLICY` and
  `REQUIRE_PRINCIPAL_RESOLVER`, with `WORKSHOP_CAPABILITY_POLICY` and `PRINCIPAL_RESOLVER` bound to
  `district-fake/`. That fake has the real district's call shape (entrypoint, then the district's
  Durable Object) but resolves every Access subject and allows everything.
- Sign-in goes through a fake Cloudflare Access issuer: a key generated for the run, its JWKS served
  by the test's network interceptor. No real team, key or secret is used.
- The model is the repo's scripted mock (`src/mock-model.ts`): 13 `executeCode` steps, then an
  answer. Each step reads the ambient test gatekeeper three times, standing in for the SCHOOL calls
  (list assignments, list submissions, get submitted work). The steps are 4.5 s apart, so the turn
  passes the 60-second standing rechecks. CopilotKit's aimock was not used: model calls are outbound
  fetches, which spend no loop depth, and the in-process mock keeps the run offline and
  deterministic.
- At 53 s a second connection signs in and opens the workspace, as the browser's reopen does
  (`useWorkspaceOpen.ts`).
- `tail-recorder/` is a streaming tail consumer on every Worker. Its events carry each invocation's
  parent span, which is how the tree is rebuilt.

Dev-only changes, none of them deployed:

- `instrumentation.patch` (workshop-backend `executeCodeMode`) gives each code run's Dynamic Worker
  the recorder as a streaming tail. It also adds the depth probes above (Overseer and the test
  gatekeeper fixture) and logs `repro.agent.resume` from `#resumeAgent`. It applies only when `REPRO_TAIL` is bound, and the loader
  requires `allowExperimental`, so the repro boots the backend with the `experimental` compat flag.
  `run.sh` applies the patch and reverts it on exit.
- Toolkit options, used only here: `startHarness({ extraWorkers })`, `connect(url, headers)`,
  `openAgentSession({ signIn })` and `WorkshopAgentSession.workspaceId`.

## Reading the output

Each invocation gets three depths, counted from the root request. Add one for the router in
production.

- **causal**: the caller is the invocation whose code made the call. Local tracing shows this.
- **edge**: on the edge, a Durable Object's calls use the I/O channels of its most recently
  delivered request that is still alive, whichever request's code makes them (workerd
  `io-context.h`, `getIncomingRequestForIoChannels`). An actor's newest request stays alive after
  it returns, until a newer one is delivered.
- **autogate**: the same under workerd's `IO_CHANNELS_FROM_RUNNING_REQUEST` autogate (workerd
  d0be81eb, 2026-11-18): the newest request still running. Its commit message describes this bug.

## What it shows

Each code run adds three to the Overseer's newest request: its Dynamic Worker, the tail stage, and
the tail loopback's `OverseerDurableObject.deliverCodeModeTrace`. The run's own gatekeeper
loopbacks (`GatekeeperLoopback` → `Overseer.startGatekeeperSession`) arrive at the same depth. The
agent turn runs in the async context of the browser session's `Overseer.open()`. Its calls go out
on the channels of whichever request was delivered last, so the next step starts three deeper.
Before every model request and tool call, `assertAgentExecution` → `admitPrincipal` →
`UserDurableObject.assertWorkshopStanding` → `PRINCIPAL_RESOLVER.principalStanding` runs from
there too:

```
step  1    4.65s  edge 3   autogate 3
step  5   23.36s  edge 15  autogate 3
step 11   51.49s  edge 33  autogate 3
               readmit after step 11: UserDO 36, resolver 37, district object 38
```

Only a fresh delivery to the Overseer resets the depth: the reopen at 53 s (step 12 back to 3), or
the standing-recheck alarm at 60 s (step 13 at 2). So what matters is how many steps pass between
fresh deliveries, not how many steps a turn has.
