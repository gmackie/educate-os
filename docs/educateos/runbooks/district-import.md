# District import

- Status: Runbook. The import is tested in memory over all six demo districts
  (`packages/educateos-district-app/__tests__/district-import.test.ts`). It has not run against a
  district's Durable Object storage yet.
- Issue: #547 (ADR-0018, the CourseKeep migration plan's step 4a). Code:
  `packages/educateos-district-app/src/district-import.ts`. Format and guarantees:
  [educateos-archive-format.md, "District import"](../educateos-archive-format.md#district-import).

How an operator restores a [district export](../educateos-archive-format.md#district-export) into a
new, empty district: when the district moves to another installation, to CourseKeep, or after
losing an installation that [point-in-time recovery](backup-and-restore.md) cannot reach. It is the
step the cutover runbook calls between "export the old district" and "open the new one".

There is no HTTP route for it, on purpose: a route would let anyone holding an administrator's
session overwrite a district. The import is a function, `importDistrictExport`, which the operator
calls from code that holds the target's stores, before the district serves anyone.

## What it does and does not restore

It restores the directory, course workspaces, artifacts and their content, the assessment record
(assignments, starter materials, submissions, feedback, grade proposals, official grade versions),
every class's modules and pages, discussions, quizzes, gradebook, announcements and weekly notes,
configuration revisions, the Content Studio's items, snapshots, releases and bindings, activity
definitions and installations, rubric releases, each class's course installs and the installed
marketplace packs.

It does not restore, and its result's `notRestored` lists whenever the archive holds any of them:

| File | Records | What to do instead |
| --- | --- | --- |
| `guardians.json` | Guardian relationships | Record them again in the admin console; the archive's file is the list to work from. Their store writes each with an audit event of what an administrator did, and the export has no history to write |
| `course-library.json` | The course library's index | Import the district's signed course bundles again. Each class's installs are restored |
| `grade-routes.json` | Grade routes | Set them again in the admin console, or let each LMS's next launch set them. Their platform services are not in the export |

Everything the export itself leaves out (its manifest's `excluded`) is not in the archive to
restore: personal workspaces, credentials and sign-in state, audit trails, the AI ledger, and the
rest.

## Before you start

1. A district export ZIP, from `admin.exportDistrict` on the old district, and its district ID
   (`districtId` in its `manifest.json`).
2. A new district installation for the same district ID that nobody has used: its district object
   holds only the directory it was seeded with. The import refuses a target that holds anything
   else.
3. The archive fits in memory where the import runs, and within `DISTRICT_IMPORT_LIMITS` (65,534
   files, 512 MiB per file, 4 GiB in all). A ZIP64 archive (past those) is refused by the bounded
   reader; pass larger `limits` only where the process can hold it.

## Steps

1. **Keep the district closed.** Do not open the new district's origin to users until step 4.
2. **Run the import** from code running in the district's object, where its stores are:

   ```ts
   import { durableDistrictStores } from "@educateos/district-app/durable-stores";
   import { importDistrictExport, lmsLiteProvider } from "@educateos/district-app";

   const stores = durableDistrictStores(ctx.storage, seed);
   const result = await importDistrictExport(stores, lmsLiteProvider(stores), archiveBytes, { districtId });
   ```

   For a rehearsal, use `inMemoryDistrictStores(seed)` instead; `seed` is the district with nothing
   in it (or the archive's own `directory.json`, which the import then leaves as it is).
3. **Read the result.** `restored` lists the files written, `alreadyHeld` those the target already
   held exactly, `contentFiles` how many content files were written, and `notRestored` what to do by
   hand (the table above). Keep the result with the cutover record.
4. **Check it.** Export the new district (`admin.exportDistrict`) and compare it with the archive:
   every file but `manifest.json` and the `notRestored` files is the same bytes, and the manifests
   differ only in `exportedAt` and `exportedBy`. The import has already checked this itself before
   answering; this is the operator's own check. Then open the district.

## When it refuses

`DistrictImportRefusedError` lists every problem in `problems`, and nothing has been written:

- `validation-failed`: the archive is not a well-formed export of this district: another
  district's, another format, a file missing or extra, a record that fails its schema, a content
  file that fails its SHA-256 or that no record names, or a manifest count the records do not
  match. Export again from the old district.
- `conflict`: the target is not empty, or is another district's. Start again with a new, unused
  district object. Do not delete records from a used one to make it pass.

A `ZipRefusedError` means the bounded reader would not read the ZIP (too large, ZIP64, an unsafe
path, a bad CRC).

If the import stops part-way (the object restarted, a store write failed), run it again with the
same archive: files already written are left alone and the rest are written. A file left half
written is refused as a conflict; start again with a new district object.
