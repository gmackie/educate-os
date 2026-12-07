import { z } from "zod";

/** SCHO-232: the prefix record formats carried before the EducateOS rename. */
const LEGACY_FORMAT_PREFIX = "schoolos"; // rename-educateos: keep

/**
 * The record format `educateos.<name>`, also accepting the `schoolos.<name>` spelling of records (rename-educateos: keep)
 * stored or signed before the rename (SCHO-232). A parsed record keeps the spelling it was stored
 * with, so stored records stay unchanged and signatures over them still verify; new records are
 * always written with the `educateos.` spelling.
 *
 * EducateOS's assessment records (rubric releases, assessment runs, AI feedback) use this one. The
 * LMS's records use the copy in `@educateos/lms-records`, so neither side imports the other for it.
 */
export function recordFormat<const Name extends string>(name: Name) {
  return z.enum([`educateos.${name}`, `${LEGACY_FORMAT_PREFIX}.${name}`]);
}
