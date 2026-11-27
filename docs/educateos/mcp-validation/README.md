# MCP production validation, November 2026

The district MCP server (PRs #443, #444, #447, #454) was validated live on two production districts:

- Northfield (`northfield.educateos.io`), which runs the native LMS-lite.
- Harbor (`harbor.educateos.io`), whose roster and grades come from Google Classroom courses on `gedu.demo.educateos.io`.

All accounts are synthetic. The client was `scripts/demo/mcp-production-demo.ts`, a scripted OAuth client that makes the same calls an MCP client such as Claude Code makes. Sign-in used the `agents.gmac.io` test identities.

A third round on 2026-11-22 compared all three supported LMSes (LMS-lite, Google Classroom, Canvas over
LTI), through both the AI workspace's School connection and outside MCP clients, after #456 (the
School connection by default) and #459 (one tool catalog, Canvas & LTI tools). See `three-lms.html`.

| File | What it holds |
| --- | --- |
| [three-stacks.html](three-stacks.html) | EducateOS LMS-lite, Google’s native Classroom MCP and Canvas over LTI. Includes the 22 Nov baseline, the 27 Nov Harbor retest and the remaining native data checks. |
| [evidence-harbor-classroom-2026-11-27.jsonl](evidence-harbor-classroom-2026-11-27.jsonl) | Timestamped results for service activation, OAuth scopes, native MCP calls by role and SDK, Classroom REST controls, EducateOS grade comparisons and test-token cleanup. Only aggregate results are included. |
| `three-lms.html` | The three-LMS report: LMS-lite, Google Classroom and Canvas, each through the AI workspace and through `/mcp`, with the 2026-11-22 evidence. Open it in a browser. |
| `evidence-harbor-classroom-2026-11-22.jsonl`, `evidence-northfield-canvas-2026-11-22.jsonl`, `evidence-northfield-admin-canvas-2026-11-22.jsonl` | That round's MCP client evidence, tokens redacted. |
| `workspace-canvas-grade-return-2026-11-22.png` | Hannah's AI workspace agent reporting the School connection checks and the queued Canvas grade return. |
| `report.html` | The comparison report: native LMS-lite, LMS-lite over Google Classroom, and the Classroom API alone, plus the evidence tables. It is a standalone page, so open it in a browser. |
| `evidence-northfield.jsonl` | Every step as Morgan Lee (Biology I P2), in UTC. Tokens are redacted. |
| `evidence-northfield-sdk.jsonl` | The official MCP client SDK (`@modelcontextprotocol/client` 2.4.0) on Northfield. It ran OAuth itself: the 401, discovery, registration, PKCE and token exchange. |
| `evidence-harbor.jsonl` | Every step as Kwame Asante (Marine Science B1), in UTC. Tokens are redacted. |
| `evidence-northfield-2026-07-28.jsonl` | 22 Nov, MCP 2026-07-28 with the scripted client: `server/discover`, the conformance checks, and approval prompts that were approved, declined and dismissed, then refresh and replay. |
| `evidence-harbor-sdk-2026-07-28.jsonl` | 22 Nov, the official SDK in `auto` mode on Harbor: it negotiates 2026-07-28, reads live Classroom grades, and handles an approval prompt end to end. |
| `evidence-northfield-sdk-2026-07-28.jsonl` | 22 Nov, the official SDK's decline path on Northfield. |
| `approval-deep-link-2026-07-28.png` | The teacher's approval page opened from a prompt's link: the request is outlined and marked. |

## Harbor Classroom comparison, 27 November

Google’s native MCP service was enabled in project `720942785348`. Its teacher and learner connections each listed zero tools. All three native reads returned HTTP 404 “Method not found.” Developer Preview enrollment for the project is unconfirmed. The service account also needs an exact read-only scope for course discovery. [Native results and next steps](three-stacks.html#google-live).

On the same Marine Science class, the teacher’s EducateOS MCP listed 90 tools. Its gradebook and the teacher’s app each matched Classroom REST on 3 assignments, 3 learners, 9 submission states and 6 assigned scores. The learner’s app matched their 3 returned scores. All 4 temporary MCP tokens were revoked.

## What passed on 21–22 November

- **Built-in OAuth 2.1.** Each step worked:
  - discovery (RFC 9728/8414) and dynamic client registration;
  - Access-gated consent, scoped to one class;
  - a PKCE S256 code exchanged for an ES256 access token bound to its delegation;
  - refresh rotation;
  - a refresh replay, which revokes the delegation, after which the live access token gets 403.
- **Reads.** These all worked: profile, my classes (filtered to the delegated class), roster, assignments and gradebook. On Harbor, `get_classroom_grades` returned live Classroom coursework, submission states and grades.
- **Drafts.** `create_module` and `create_quiz` ran immediately.
- **Queued writes.** `create_announcement` and `publish_quiz` queued. The teacher approved them over HTTP, and the students (Lucía Delgado, Nia Fontaine) saw the results.
- **Refusals.**
  - A class outside the delegation answered `not-found`.
  - Admin tools (`create_school`, `get_roster_sync_status`) answered `not-found` for a teacher.
  - Students got 403 at `/oauth/authorize` and on the MCP management API.

- **The official client SDK.** `@modelcontextprotocol/client` 2.4.0 connected with only a stand-in for the browser, which was the teacher's Access session approving consent:
  - it negotiated protocol `2025-11-25`;
  - it listed 85 tools, 45 of them read-only;
  - it called `list_my_teaching_offerings`, which returned only Biology I P2;
  - on the read-only connection, its `create_module` call was refused with `forbidden`.

- **MCP 2026-07-28 (22 Nov, after #454).**
  - **Stateless.** There is no `initialize`. `server/discover` lists `2026-07-28`, and every result carries `resultType` and `serverInfo`.
  - **Rejections, checked against the live endpoint:**
    - an unsupported version gets `-32022`;
    - a request missing `_meta` fields gets `-32602`;
    - a header that disagrees with the body gets `-32020`;
    - an unknown method gets `404 -32601`;
    - GET and DELETE get `405`;
    - a stale session ID is ignored;
    - a forged `requestState` gets `-32602`.
  - **Approval prompts.** A queued write returns `input_required`, with a URL elicitation to `/teach/#/mcp/<request ID>`. The retry reports `applied`, or `declined` with the reason, or, if the page was dismissed, that the request is still queued.
  - **Official SDK.** On Harbor it ran this flow by itself in `auto` mode. Students saw only the approved announcements.
  - **Revoked tokens** now get `401 invalid_token` (it was `403`).

Every demo connection was revoked afterwards. Neither district has an active delegation or a pending approval from these runs.

## Found and fixed during the run

- **#444:** the district Worker's assets answered `/mcp` and the OAuth metadata with the UI's single-page fallback. `DISTRICT_WORKER_ROUTES` now lists those paths.
- **#447:** the teacher's approval of a queued `publish_quiz` returned 403, because the approved change ran under the client's delegation and `publish` is never delegable. A confirmation now applies under the confirming person's own authority.
- **#454:** a token whose delegation was revoked answered 403. MCP requires 401 for an invalid token, so the client signs in again.
- **Not a server issue:** the 21 Nov SDK run negotiated `2025-11-25` only because the SDK client defaults to the legacy handshake. With `versionNegotiation: { mode: "auto" }` it negotiates `2026-07-28`.

## Not covered

- No Claude, ChatGPT or Cursor app has connected yet. The official SDK they build on has, on both protocol revisions. The only things it didn't do itself were the browser steps: consent, and opening the approval page.
- MCP Apps, the tasks extension, `subscriptions/listen`, resources and prompts aren't offered. The server exposes tools only.
- On Harbor, announcements, quizzes and modules an AI client authors stay in EducateOS and are not posted to Google Classroom.
- Grades go to Classroom only through the passback gate, on coursework EducateOS created.

## Production configuration this relies on

The district runbook covers this: see [production-instance.md](../runbooks/production-instance.md#organization-mcp-endpoint).
