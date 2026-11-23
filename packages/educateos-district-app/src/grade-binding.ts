import { localGradeBinding } from "@educateos/academics";
import { DesiredState } from "@educateos/config";
import type { AuthorityBinding } from "@educateos/contracts";
import type { DistrictAppStores } from "./stores.ts";

/**
 * The district's binding for official grades (ADR-0018), from the head configuration revision:
 * EducateOS holds them, and syncs them out to an LMS unless the configuration's
 * `grades.returnToLms` is `false`. A district with no configuration, or without the setting, may
 * return grades, as before the setting existed.
 */
export async function districtGradeBinding(config: Pick<DistrictAppStores["config"], "list">): Promise<AuthorityBinding> {
  const head = (await config.list()).at(-1);
  const desired = head === undefined ? undefined : DesiredState.safeParse(head.desired);
  return localGradeBinding(desired?.success !== true || desired.data.grades?.returnToLms !== false);
}
