# The `.educateos` student archive, format version 1

A `.educateos` file is what a learner takes with them when they leave a district or a course
closes (roadmap P01, §0.6, §6.1). It holds their own work and what was shared with them. It never
holds anything secret, nobody else's content, or anything that identifies records inside the
district. `@educateos/portability` writes it (`StudentArchiveExporter`) and checks it
(`validateArchive`). Moving an archive into another district (P02) is described under
"Transfer to another district" below.

Media type: `application/vnd.educateos.student-archive+zip`.

## Container

The file is a ZIP archive restricted to a small subset of the format, so that a reader can reject
anything unusual instead of trying to interpret it:

- one disk, no ZIP64, no encryption, no data descriptors, and no extra fields or comments, either
  per entry or for the archive;
- each entry is stored, or compressed with raw deflate (method 8), and is deflated only when that
  makes it smaller;
- entry names are UTF-8 (flag bit 11, the only flag allowed). Each is made of lowercase ASCII
  segments matching `[a-z0-9][a-z0-9._-]*`, joined by single slashes. A segment may not contain
  `..`, and a name is at most 200 characters;
- entries are laid out back to back in central-directory order, so no two entries can share
  bytes;
- every entry carries the MS-DOS epoch, 1980-01-01 00:00, as its timestamp. `manifest.json` comes
  first and the other entries follow in byte-wise path order.

The output depends only on the archive's contents. An export of the same records, with the same
export time and export ID, produces identical bytes.

### Reading limits

`validateArchive` reads under `ARCHIVE_LIMITS` and rejects the whole archive if any limit is
exceeded:

| Limit | Value |
| --- | --- |
| Entries | 10,000 |
| One entry, inflated | 64 MiB |
| All entries, inflated | 512 MiB |
| Inflated-to-compressed ratio, for entries over 1 MiB | 100 |

Inflation is streamed and stops as soon as an entry produces more bytes than it declared. A header
that understates an entry's size is therefore caught without the entry ever being fully expanded.
CRC-32, the local headers and the central directory must all agree.

## Layout

```
manifest.json
provenance.json
artifacts/a1/artifact.json        an artifact and its revision lineage
artifacts/a1/r1.md                each held revision's content, by revision number
artifacts/a1/r2.md
submissions/s1/submission.json
submissions/s1/part1.md           only when the submitted revision is not exported with its artifact
feedback/f1.json
resources/res1/resource.json
resources/res1/content.md         only for redistributable resources
```

Content files are named `<number or part>.<extension>`, with the extension taken from the media
type (`md`, `txt`, `csv`, `png`, and so on). An unknown media type gets `bin`.

Every JSON entry is canonical: object keys are sorted and there is no whitespace. Every schema is
strict, so an unknown field anywhere rejects the archive.

## Identifiers

Every identifier in an archive is local to that export:

| What | Form | Example |
| --- | --- | --- |
| Export | 32 lowercase hex | `0f3c…` |
| The learner (subject) | `learner-` + 16 hex | `learner-9a1b2c3d4e5f6071` |
| Staff authors | `staff-N` | `staff-1` |
| Artifacts | `aN` | `a2` |
| Revisions | `aN-rM`, where M is the revision number | `a2-r3` |
| Submissions | `sN` | `s1` |
| Feedback | `fN` | `f1` |
| Resources | `resN` | `res1` |

District principal, artifact, revision, submission, workspace and offering IDs, and storage keys,
never appear in an archive, and the schemas reject their shapes wherever an identifier is
expected. The exporting district records the mapping from local to internal IDs server-side
(`ExportMappingStore`), keyed by export ID. The mapping is not part of the archive, so someone
holding only the archive cannot learn a district ID from it.

Courses and terms appear by display name only (`"Biology I"`, `"Period 2"`, `"Fall 2026"`), and so
does the district.

## `manifest.json`

```json
{
  "format": "educateos.student-archive",
  "formatVersion": 1,
  "exportId": "…",
  "district": { "displayName": "Northfield Public Schools (synthetic)" },
  "exportedAt": "2026-10-20T12:00:00.000Z",
  "subject": "learner-…",
  "items": [
    {
      "path": "artifacts/a1/r1.md",
      "kind": "artifact-revision",
      "digest": "sha256:…",
      "sizeBytes": 16,
      "mediaType": "text/markdown",
      "rights": { "mode": "learner-work" }
    }
  ]
}
```

`items` lists every entry except the manifest itself, exactly once and in archive order. `digest`
is SHA-256 over the entry's bytes. For a revision's content this equals the revision's digest in
the district, so a submission receipt can be checked against the archive.

### Item kinds and source rights

| Kind | Entry | Rights it may carry |
| --- | --- | --- |
| `artifact` | `artifact.json` | `learner-work`, or `link` for an external reference |
| `artifact-revision` | revision content | `learner-work` |
| `submission` | `submission.json` | `learner-work` |
| `submission-file` | submitted content | `learner-work` |
| `feedback` | `fN.json` | `shared-feedback` |
| `resource` | `resource.json` | `link`, `embed`, `permitted-excerpt`, `licensed-copy` |
| `resource-content` | resource content | `permitted-excerpt` or `licensed-copy` with `redistribution: "permitted"` |
| `provenance` | `provenance.json` | `export-metadata` |

These are the rights modes from roadmap §5.3. `link` and `embed` material may be pointed at but
never copied, so it is never carried as content. A copy or an excerpt is carried only when its
license permits redistribution. Every content item must be redistributable (`mayRedistribute`).

## Records

`artifact.json` holds the artifact's type, title and work context (`personal`, or `course` with
course, section and term names), its creation time, and its whole stored lineage, oldest first.
Each revision records its number, its parent, its time, its author (the subject or a staff
pseudonym), its media type, digest and size, the AI-assistance declaration, its origin (`authored`,
`uploaded`, `external-reference`, `baseline`, or `imported` for work brought in from another
district's archive), and its content. The content is either
`{ "kind": "file", "path": … }` or, for an `external-ref` artifact,
`{ "kind": "reference", "url": … }`. The history must be one linear chain: each revision's parent
is the one before it.

`submission.json` holds the activity title, the work context, the submission time and its parts.
Each part has the submitted digest and one of three forms of content:
- `revision`: the revision is in the archive with its artifact;
- `file`: the submitted content is carried as the submission's own file;
- `not-included`: the district no longer holds it or may not export it. The digest still
  identifies it.

`fN.json` holds feedback a teacher shared with the learner: the submission it is about, when that
submission is in the archive, its author's pseudonym, its time and its text. Feedback anchored to a
place in the submitted work also has an `anchor`: the part, numbered from 1 in the submission's
order, and the region in it (`text-range`, `[start, end)` in UTF-16 code units of the part's text,
or `area`, a rectangle in fractions of the page or image), as the assessment service records it.
Validation refuses an anchor to a part the submission does not have.

`resource.json` holds a cited learning resource's title and a reference (`{ "url": … }`), its
content (`{ "path", "mediaType", "digest", "sizeBytes" }`), or both.

`provenance.json` holds the export ID, the generator (`@educateos/portability`), and one policy
decision per record (`artifact`, `submission`, `feedback` and `resource` items). Each decision
names the record's local ID, the action that was asked (`export`, or `read` for a resource cited
only as a reference), and the ID of the district rule that allowed it.

## What an export includes

The exporter asks the district's policy engine for `export` on every item, as the learner, and
builds every request from stored records. It collects:

- every artifact in the learner's personal workspace;
- every artifact in a course workspace whose term is over (`completed`, `retained` or
  `eligible-for-deletion`). While a course is running, the learner's work in it travels only
  through their submissions;
- the learner's own live submissions (a withdrawn one is left out). A submitted revision whose
  artifact is not in the archive is exported, through the artifact service, as the submission's
  own file;
- feedback shared with the learner: the teacher's own comments once the assignment's feedback
  visibility releases them, exactly what the assessment service shows the learner. A suggested
  score or comment is never shown, so it is never exported;
- resources the learner's work cites. The Content Studio keeps no per-work citations yet, so a
  resource counts as cited when one of its releases was bound to a class the learner was enrolled
  in. A resource is carried as content only when policy allows exporting it and its rights permit
  redistribution. Otherwise it is carried as a reference to its canonical `https` URL, if the
  learner may read the resource. A link-only resource is therefore always a reference.

`DistrictStudentRecordSource` reads these records from the assessment service's store (E01) and
the Content Studio's storage (C03). A release's rights are the widest use its license permits;
redistribution is `permitted` only under a license the studio recognized (a Creative Commons
license or a public-domain mark), never under a bare claim.

**The district's resource export grant.** The v1 rule table has no `export` grant for learning
resources, so by default every cited resource is a reference. A district turns copies on with the
`student-portability` pack's `redistributableResourceExport` setting (off by default).
`learnerResourceExportEnabled` reads it from the compiled configuration and
`withLearnerResourceExport` then appends the rule `portability.learner.resource-export`: an
actively enrolled student may export their class's `course` resources. Appended, it can only turn
the default deny into an allow. The exporter still copies a resource only when its rights permit
redistribution.

## What an export never includes

- **Other learners' content.** The exporter re-checks ownership on every record a source returns,
  and policy denies the rest.
- **Teacher-only notes.** Feedback that is not shared with the learner is dropped before policy is
  consulted, and policy would deny it anyway.
- **Tokens and credentials.** Reference URLs lose their userinfo, query and fragment, which is
  where share keys and signatures are kept. Every text entry is screened for secret-shaped text
  (`findSecretShapes`): private keys, JWTs, bearer tokens, cloud and API keys, credentials in URLs,
  token parameters, and `password=`-style assignments. An item that contains any is withheld, and
  the export result reports it (`withheld`) so the learner can remove the secret and export again.
  Binary content is not screened.
- **District IDs and storage keys.** These are replaced as described under Identifiers.
- **Material whose rights forbid redistribution.** See source rights above.

## Taking an archive from the district app

A student takes their own archive from the district app (SCHO-371):

- **Route:** `student.exportArchive`, `GET /api/student/archive`, and in the Student app, Settings →
  Take your work with you → Download my work. The response is JSON: `fileName`
  (`educateos-archive-<date>.educateos`), `mediaType`
  (`application/vnd.educateos.student-archive+zip`), `base64` (the archive), `manifest` (the same
  object as its `manifest.json`) and `withheld` (the items left out because they held secret-shaped
  text: kind, title and what was found, never the text itself).
- **Who:** the signed-in student, for themselves. The route belongs to the student surface, so
  staff and guardians are refused before anything is read, and it takes no parameter that could
  name another student. There is no route yet for staff, guardians, or an administrator acting for
  a student who has left.
- **Policy:** the district app's engine decides `export` on every item as the student, as described
  above, and records every decision in the audit trail under the request's correlation ID. The
  archive's `provenance.json` names the rule that let each record in.
- **What the district keeps:** the export's ID mapping (`ExportMappingStore`), one row per export
  in the district's Durable Object (`educateos_export_mappings`). It is never in the archive or the
  response. The district Worker logs each export's item count, withheld count and size
  (`student.archive.export`), never who took it or what is in it.
- **Size:** the archive is built in memory and answered in one response. A reader accepts it only
  within the limits under Container.

## Validation

`validateArchive(bytes)` returns a typed `ValidatedArchive` view, or rejects the archive with
`validation-failed`. It checks, in order:

1. that the ZIP is within the reading limits and the format subset;
2. that the manifest is the first entry and parses strictly;
3. that the manifest lists exactly the other entries, in order, with matching digests and sizes;
4. that each item's rights suit its kind, and that every content item is redistributable;
5. that no text entry, the manifest included, contains secret-shaped text;
6. that every record parses strictly and is stored at its canonical path;
7. that every content entry is named by exactly one record and agrees with it about digest, media
   type and size;
8. that histories are linear, references between records resolve, and every author is the subject
   or a staff pseudonym;
9. that the provenance file belongs to this export and accounts for exactly the archive's records.

Validation never writes anything into a district.

## Git export

`gitFastImport(archive, artifactId)` turns one artifact's history in a validated archive into a
`git fast-import` stream. It produces one commit per revision, oldest first, on `refs/heads/main`,
with the revision's file named from the artifact's title. Authors are the export's pseudonyms, at
addresses under the reserved `.invalid` domain, and AI assistance is noted in the commit message.
A learner can rebuild the history locally:

```sh
git init history && cd history && git fast-import < ../essay.fi && git checkout main
```

EducateOS does not host the repository. Links (`external-ref` artifacts) have no content and cannot
be exported this way.

## Comprehensive Learner Record (CLR 2.0)

CLR 2.0 credentials are verifiable credentials that the district signs as issuer. Issuing one
needs issuer signing keys the district holds, publishes and can rotate or revoke. It also needs a
district decision about which records it will assert as achievements, under which achievement
definitions, and for whom. The learner identifier in the credential must also not be the district
principal ID.

`@educateos/portability` therefore defines the `ClrIssuer` seam. The default,
`UNCONFIGURED_CLR_ISSUER`, refuses with `unavailable`, and every district has it until it opts in.
EducateOS never builds a credential out of an archive's contents on its own.
[ADR-0009](adr/0009-clr-issuer.md) (Proposed) sets out the decisions an implementation needs.

`DistrictClrIssuer` implements the seam for a district that configures it (`DISTRICT_CONFIG.clr`
and the `CLR_SIGNING_KEY` secret, see the district Worker's README): `student.exportClr`
(`POST /api/student/archive/clr`) exports the student's archive exactly as `student.exportArchive`
does and returns a CLR 2.0 credential over the teacher-approved course completions and competency
attainments of the learner it is about, identified by a salted hash of their roster `sourcedId`:
an EdDSA VC-JWT by default, or with `mediaType: "application/vc+ld+json"` a JSON-LD credential
with embedded `eddsa-rdfc-2022` proofs. A learner the district records as a minor is refused; their
guardian requests it with `guardian.childClr`, issued over an archive that holds only provenance.
The archive itself is unchanged and carries no credential.

## Transfer to another district

A learner who moves districts takes their archive with them under a consent (roadmap P02). The
root (`educateos.io`) is never on the path (ADR-0001): no transfer step has a client for it.

**Consent.** `issueTransferConsent` records a `TransferConsent` at the source district. It names
one export (its `exportId` and learner pseudonym), the item classes consented to (`artifacts`,
`submissions`, `feedback`, `resources`), the source and destination districts by display label
and, optionally, fleet instance ID, and an expiry of at most 90 days. Who consents follows the
district's `ConsentAgePolicy`: the learner at or over its `selfConsentAge`, a guardian below it.
The learner's age is used for that check and never stored. A consent can be revoked
(`revokeTransferConsent`), which sets `revokedAt` and nothing else.

**Transfer package.** `issueTransferPackage` validates the archive and signs a detached
`TransferStatement` with the source district's fleet agent identity (`@educateos/fleet`: Ed25519,
context `educateos-fleet/v1`, message kind `student-transfer`). The kind is in the signed bytes, so
no other fleet message, and no revocation notice, verifies as a transfer. The statement covers the archive's SHA-256
digest, the export ID and pseudonym, the consent's ID and the digest of its grant (every field but
`revokedAt`), and both districts. The archive bytes are unchanged.

**Channels.** A package travels one of two ways:
- `learner-carried`: the learner downloads a `.educateos-transfer` file
  (`application/vnd.educateos.transfer+json`: the archive in base64url, the consent and the
  signature) and uploads it at the destination;
- `direct`: the source pushes the same body over HTTPS to the destination's transfer endpoint.
  Only signed packages are pushed, and the endpoint accepts them only from sources whose key its
  admin has pinned.

**Import.** `StudentArchiveImporter.importStudentArchive(bytes, signature, consent, target)` at
the destination:
1. runs `validateArchive`, then refuses the whole archive if any record or content entry holds a
   district ID shape or secret-shaped text, binary content included;
2. verifies the signature when the source is pinned (by label or instance ID). An unsigned or
   unpinned file is accepted only if it was learner-carried and the admin's policy accepts
   unverified sources; it is then marked `unverified-source`;
3. checks the consent is for this archive, from the archive's district, to this district,
   unexpired, and revoked neither in the copy that arrived nor by a revocation notice the source
   sent (see below);
4. applies the admin's `DestinationImportPolicy`: only item classes both consented and accepted
   are imported, and the rest are recorded as skipped;
5. checks the target against any admin-confirmed `PortableIdentityLink` for the archive's learner.
   A direct push needs one, because it names the learner.

Each item becomes a new artifact, with a fresh local ID, in the target's personal workspace. It is
therefore `personal-private`: never course work, and not visible to teachers. Submissions arrive as
`evidence` summaries, feedback and cited references as documents. A link to a document host the
destination has not approved is skipped. Every artifact is created in one batch
(`LearningArtifacts.importArtifacts`), a single commit, so an import that fails part-way creates
nothing and needs no cleanup; every revision it creates has the origin `imported`. Once the batch
has committed, the archive's ledger reservation is never released, even if recording the import
fails, so the same archive is never imported twice. The `ImportRecord` keeps the source district's label, the
archive digest, how the source was verified, and the map from archive-local IDs to new artifact
IDs. Import is idempotent on the archive digest.

**Portable learner identity.** A `PortableIdentityLink` is a destination admin's confirmation that
the learner an archive calls `learner-…`, from a given district, is a given local principal. It is
never a credential: nobody signs in with it and it grants nothing. EducateOS has no global child
identity broker (roadmap §12 defers one), so the only cross-district identifier is the export's own
pseudonym, and a person at the destination makes the link.

**Revocation.** The source refuses to sign or push under a revoked consent, and the destination
refuses a consent marked revoked. A learner-carried file downloaded before revocation carries the
consent as it was then, so the source also sends a notice: `issueConsentRevocationNotice` signs a
`ConsentRevocationNotice` (the consent's ID and grant digest, the export, the pseudonym, both
districts and the time, kind `consent-revocation`) and `ConsentRevocationChannel` pushes it over
HTTPS to the destination's `ConsentRevocationEndpoint`. The destination records it in its
`ConsentRevocationList` only when it verifies against a key pinned for the notice's source and
names this district as the destination; the importer checks that list before every import. A
district the destination has not pinned cannot revoke there, just as its signatures are not
verified there. As with transfers, the root is never on the path.

## District export

The `.educateos` archive is one learner's. A district administrator who wants the district's own
copy of its records, or who is leaving EducateOS ([offboarding runbook](runbooks/district-offboarding.md)),
takes a **district export** instead (SCHO-364, streamed since SCHO-367). It is a different file with a different reader:
district records under the district's own IDs, for the district's own systems, not something a
learner carries to another district.

- **Route:** `admin.exportDistrict`, `GET /api/admin/district/export.zip`, and the Export button
  on the admin console's dashboard. The response body is the ZIP itself, streamed:
  `Content-Type: application/zip`, `Content-Disposition: attachment; filename="<district>-<date>.zip"`,
  `Cache-Control: no-store`. The API client reads it with `download("admin.exportDistrict")`,
  which resolves with the `Response`; `call` refuses the route. Before SCHO-367 the route was
  `GET /api/admin/district/export` and answered the ZIP as base64 inside JSON, refused past 32 MiB of
  held content; that path is gone, so an old caller is told 404 rather than handed a ZIP it would
  read as JSON.
- **Who:** a district administrator, over HTTP, as a person. The request is decided on the district
  as a `restricted` resource with the action `export`, so only the rule `admin.district.export`
  allows it: not school administrators, teachers, students, agents or another district's
  administrators. The decision is in the policy audit trail. The district Worker logs
  `district.export` with the record counts and size, never the contents.
- **Container:** the deterministic ZIP subset of `@educateos/zip` (DOS-epoch timestamps, records
  deflated when that makes them smaller, `content/` files stored as they are, since most are images,
  documents and audio that are compressed already), written by `zipStream`. `manifest.json` comes
  first, the rest in byte-wise path order. Past 65,534 files or 4 GiB the ZIP64 end records are
  added, which every general-purpose unzip tool reads (`@educateos/zip`'s own bounded reader does
  not).
- **Size:** no limit. The records are read first, so the manifest can name every file; each content
  file is read only when the stream reaches it, and let go once written, so the Worker holds the
  records and one content file at a time, whatever the district holds. A content file that cannot
  be read part-way errors the stream, so the download fails rather than ending short; export again.
  The log line is written only when the whole ZIP has been sent.

Every record is JSON in the shape the district's stores keep it (the Zod schemas in
`@educateos/contracts`, `@educateos/workspaces`, `@educateos/learning-artifacts`,
`@educateos/lms-records`, `@educateos/curriculum`, `@educateos/discussions`, `@educateos/quizzes`):

| Path | Holds |
| --- | --- |
| `manifest.json` | `format` (`educateos.district-export/v2`), district ID and name, `exportedAt`, `exportedBy`, record `counts`, every other `files` path, `notCopied` and `excluded` |
| `directory.json` | The academic directory: district, schools, terms, catalog courses, offerings, principals (with their sign-in identities), enrollments and role assignments |
| `workspaces.json` | Course workspaces, course grants, term closures and the retention job's deletion records |
| `artifacts.json` | Artifacts in course workspaces, and any artifact a submitted revision belongs to, with their revisions (whole lineage for course artifacts; the submitted revisions only otherwise), pins and shares |
| `assessment.json` | Assignments, starter materials, submissions, feedback, grade proposals and official grade versions |
| `guardians.json` | Guardian relationships, in every status |
| `config.json` | Applied configuration revisions. Credentials are never in configuration (ADR-0004), so none are here |
| `content-studio.json` | The Content Studio's items (with their review state and source), releases and class bindings |
| `activities.json` | Every activity installation an assignment or a module places, and every version of each definition those installations, and the classes' course installs, were made from |
| `rubrics.json` | The signed rubric release every assignment names |
| `course-library.json` | The course library's index (each imported course version, its publisher and units) and each class's course installs |
| `marketplace-packs.json` | The curriculum packs installed from signed marketplace listings |
| `grade-routes.json` | Where each class's teacher-approved grades go (ADR-0018): kept in EducateOS, or returned to an LMS and through what, with the Google Classroom course where there is one. The platform services a route was set up with are not exported; the LMS's next launch records them again |
| `offerings/<offering>/course-content.json`, `discussions.json`, `quizzes.json`, `gradebook.json`, `announcements.json`, `weekly-notes.json` | Each class's modules and pages, discussion board, quiz book (students' extended time on its quizzes included, SCHO-383), gradebook settings and markers, announcements, and its teachers' weekly notes to families, where the class has any |
| `content/<sha256 hex>` | The bytes of every revision and starter material the district holds inline or in R2, and every Content Studio snapshot, once per digest. The name is the content's SHA-256, so a reader verifies each file against the records that name it |

Content held outside the district (an approved external link, a registered content provider) is
named in the manifest's `notCopied` by digest and reference, not copied.

**Not in it**, as the manifest's `excluded` list repeats: personal workspaces and their artifacts
(they are their owners' alone; each student takes them with their own `.educateos` archive, and a
personal-private artifact in a course workspace is left out too), credentials and sign-in state
(device tokens, pairing rooms, ops keys, guardian invitation tokens, pending identity links), the
policy and ops audit trails and the Content Studio's review trail, the AI ledger and funding
allocations, Workshop user links, Assessment CI runs (their store cannot list them yet), the
framework catalog mirror (published catalog data), the course library's signed course packages
themselves (their index and installs are in it), notifications, calendar feeds, email preferences
and the digest ledger, the roster sync mirror, and student archive export mappings.

It is not screened for secret-shaped text, as the learner archive is: it is the district's own
record, and holds student personal information. Keep it under the district's data-governance
rules.

The harness test `packages/educateos-harness/__tests__/district-export.test.ts` exports the seeded
Northfield showcase and checks it against the API's own views: directory and work counts from
`admin.health`, every principal `admin.authoring` lists, every submitted revision with content
whose SHA-256 matches, a class's modules and assignments as its teacher sees them, no personal
workspace content, and refusal to a teacher and a student. Since SCHO-367 it adds more than 32 MiB of
uploaded class work first and checks every upload comes back whole, checks the download headers and
that the manifest is the first entry, and checks the Content Studio, activity, rubric, course library
and marketplace files against their counts. `packages/educateos-district-app/__tests__/district-export.test.ts`
checks that no held content is read before the stream reaches it, that a failed read errors the
stream, and that weekly notes are found.

### District import

`importDistrictExport` (`packages/educateos-district-app/src/district-import.ts`, #547) writes a
district export back into a district's stores, through each store's own interface, and the LMS
records through the `LmsProvider` port's `restore` (ADR-0018). It has no HTTP route; an operator
calls it from code that holds the target's stores ([district import runbook](runbooks/district-import.md)).

Before writing anything it reads the archive with `@educateos/zip`'s bounded reader
(`DISTRICT_IMPORT_LIMITS` by default, so no ZIP64), and refuses with `DistrictImportRefusedError`
(`validation-failed`, every problem listed) unless: the format is `educateos.district-export/v2`;
the manifest, `directory.json` and the caller's `districtId` name the same district; the archive
holds exactly the files the manifest names; every record file passes its schema; every
`content/<hex>` file's SHA-256 is its name, every held reference has its file, every file is named
by a record and `notCopied` lists exactly the content held elsewhere; and every manifest count
matches the records.

It then compares each file with what the target's own export would write for it, under the
archive's directory. A file the target already writes byte for byte is left alone; one it writes
empty is restored; anything else refuses the import (`conflict`) before anything is written. The
directory is written only if its store has not been committed to since it was seeded, and the
workspace and artifact stores must be empty whole, personal records included. Activities, rubric
releases and weekly notes, which their stores cannot list, are checked under the keys the archive
names. So an import runs again as a no-op, and one interrupted part-way can be run again. After
writing, it exports the target again and refuses to report success unless every restored file comes
back byte for byte.

Two store writes count rather than set a revision, so the import repeats them: a gradebook's settings
are saved as many times as its exported `revision`, and a Content Studio item is stored at each
revision up to its exported one. The stores keep only the latest of either, so what they hold
afterwards is what was exported.

What it does not restore, as `DISTRICT_IMPORT_NOT_RESTORED` lists, and the result's `notRestored`
repeats for the records an archive actually holds:

| File | Records | Why |
| --- | --- | --- |
| `guardians.json` | Guardian relationships | The store's only write records a relationship together with an audit event of what an administrator did to it, and the export holds none of a relationship's history: restoring one would write a history that did not happen. An administrator records them again |
| `course-library.json` | The course library's index (`courses`) | Each index entry names a signed course package the export leaves out, so a restored entry would offer teachers a course that cannot be installed. Importing the signed bundles again writes the index. Each class's installs (`installs`) are restored |
| `grade-routes.json` | Grade routes | They are kept by the district Worker's LTI stores, outside the district application's stores, and a route that returns grades to an LMS needs the platform services the export leaves out. The LMS's next launch, or an administrator, sets them again |

Workspace promotions and the workspace outbox are not in the export, so a restored district starts
with neither.

`packages/educateos-district-app/__tests__/district-import.test.ts` seeds each of the six demo
districts with a class's LMS records through the district API (an essay assignment with starter
material, submissions with text and image content, feedback and a grade, gradebook settings saved
twice and a marker, a module with a page, a discussion, a quiz attempt, an announcement and a weekly
note), exports it, imports it into fresh stores seeded with only the district, and exports again.
Every file of the second export is the first's byte for byte, and its manifest differs only in
`exportedAt` and `exportedBy`, which are compared separately; exported by the same person at the same
moment, the whole ZIP is the same bytes. The test also checks the import's refusals and that a
guardian relationship is reported as not restored.

## Versioning

`formatVersion` changes whenever a reader of the old version could misread an archive written in
the new one. Readers reject any version they do not know.
