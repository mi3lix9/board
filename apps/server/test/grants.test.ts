import { expect, it } from "@effect/vitest";

import { parseGrants } from "../src/grants.ts";

it("parses pattern=principals:permissions entries", () => {
  expect(parseGrants("eng/=user:a,bob@x.com:read+post; *=*:read")).toEqual({
    grants: [
      {
        can: ["read", "post"],
        channels: ["eng/"],
        principals: ["user:a", "bob@x.com"],
      },
      { can: ["read"], channels: ["*"], principals: ["*"] },
    ],
  });
});

it("parses the JSON form", () => {
  expect(
    parseGrants('[{"channels":["docs/"],"principals":["*"],"can":["read"]}]')
  ).toEqual({
    grants: [{ can: ["read"], channels: ["docs/"], principals: ["*"] }],
  });
});

it("names the broken entry and the fix", () => {
  for (const raw of [
    "eng/user:a:read",
    "eng/=user:a:fly",
    "=user:a:read",
    "[1]",
  ]) {
    const parsed = parseGrants(raw);

    expect("error" in parsed && parsed.error.includes("Fix:")).toBe(true);
  }
});

it("treats an empty value as no grants", () => {
  expect(parseGrants("  ")).toEqual({ grants: [] });
});
