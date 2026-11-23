import { describe, expect, it } from "vitest";
import { NORTHFIELD } from "@educateos/fixtures";
import { districtGradeBinding } from "../src/grade-binding.ts";
import { bootDistrict, NF, northfieldConfig } from "./support.ts";

describe("the district's grade binding (ADR-0018)", () => {
  it("syncs grades out to an LMS unless the configuration says not to", async () => {
    const district = await bootDistrict(NORTHFIELD);
    // No configuration yet: grades may be returned, as before the setting existed.
    expect(await districtGradeBinding(district.stores.config)).toMatchObject({ source: "local", syncDirection: "outbound" });

    const apply = (grades?: { returnToLms: boolean }) => district.ok(district.tokenFor(NF.admin), "admin.applyConfig", {
      body: { document: { ...northfieldConfig(), ...(grades === undefined ? {} : { grades }) }, acknowledgeApprovals: true },
    });
    await apply();
    expect((await districtGradeBinding(district.stores.config)).syncDirection).toBe("outbound");
    await apply({ returnToLms: false });
    expect(await districtGradeBinding(district.stores.config)).toMatchObject({ source: "local", syncDirection: "none" });
    await apply({ returnToLms: true });
    expect((await districtGradeBinding(district.stores.config)).syncDirection).toBe("outbound");
  });
});
