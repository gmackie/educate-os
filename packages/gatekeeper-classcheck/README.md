# ClassCheck connector

Set `CLASSCHECK_MCP_URL` to the district's ClassCheck MCP deployment. The hosted endpoint is `https://classcheck.io/mcp`. The Workshop hides an unconfigured connector. A connected account can grant the whole attendance contract or selected tools. Whole-contract grants cover the three attendance reports and the two mark proposals. Additional tools published by the server require a connector contract change.

By default each person signs into their ClassCheck account through OAuth. Reads report an observation scoped to that account. Mutations enter the Workshop approval queue and propose a change for teacher approval in ClassCheck.

## District roster and LTI

A district administrator can download a single offering's OneRoster 1.1 ZIP from `GET /api/admin/roster-export/classcheck/offerings/{offeringId}`. Import the ZIP in ClassCheck's district-admin import preview and review unresolved users before applying. The corresponding PlayTrek export uses `playtrek` in the URL. The ZIP uses district principal and offering IDs as the OneRoster sourcedIds. Grade bands that leave the student's grade ambiguous produce an empty grade.

Register ClassCheck's login URL `https://classcheck.io/lti/login` and launch URL `https://classcheck.io/lti/launch` with the district's LTI platform. Pin the product's published tool key and enable only the deployment's authorized offerings and services. To reconcile identities with the SIS import, set deployment `privacy.rosterIdentifiers` to true. Signed launches then carry LIS `person_sourcedid` and `course_section_sourcedid`, and NRPS includes `lis_person_sourcedid`. The LTI subject stays pairwise to that tool.
