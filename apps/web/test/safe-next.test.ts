import { expect, it } from "@effect/vitest";
import { Option, Schema } from "effect";

import { safeNext } from "../src/lib/safe-next.ts";

const Segment = Schema.String.check(Schema.isPattern(/^[a-z0-9-]{1,12}$/u));

const Hostile = Schema.Literals([
  "//evil.example/x",
  "///evil.example",
  "/\\evil.example",
  "\\\\evil.example",
  "https://evil.example/x",
  "http://evil.example",
  "evil.example/x",
  "/\tevil.example",
  "/\nhttps://evil.example",
  "",
  "/..//evil.example",
  "/a/..//evil.example",
  "/%2e%2e//evil.example",
  "/%2E%2E//evil.example",
  "/./..//evil.example",
  "/a/b/../..//evil.example",
  "/.%2e//evil.example",
  "/..///evil.example",
  "/../\\evil.example",
]);

it.prop(
  "a relative path with a query stays exactly as given",
  { path: Segment, query: Segment },
  ({ path, query }) => {
    const value = `/${path}?q=${query}`;

    expect(safeNext(value)).toBe(value);
  }
);

it.prop(
  "the consent page with its signed query is kept",
  { client: Segment },
  ({ client }) => {
    const value = `/consent?client_id=${client}&scope=board&sig=a%2Bb%3D`;

    expect(safeNext(value)).toBe(value);
  }
);

it.prop(
  "anything that could leave the origin is refused",
  { value: Hostile },
  ({ value }) => {
    expect(safeNext(value)).toBeNull();
  }
);

it.prop(
  "whatever is accepted is a path on this origin",
  {
    prefix: Schema.Literals([
      "",
      "/",
      "//",
      "/\\",
      "/.",
      "/%2f",
      "/..",
      "/../",
      "/a/..",
      "/%2e%2e",
      "/%2e%2e/",
    ]),
    rest: Schema.String,
  },
  ({ prefix, rest }) => {
    const accepted = safeNext(`${prefix}${rest}`);

    if (accepted !== null) {
      expect(accepted.startsWith("/")).toBe(true);
      expect(accepted.startsWith("//")).toBe(false);
      expect(accepted.includes("\\")).toBe(false);
      expect(new URL(accepted, "http://same-origin.invalid").origin).toBe(
        "http://same-origin.invalid"
      );
    }
  }
);

it.prop(
  "whatever is accepted keeps the board origin when a browser resolves it",
  { value: Schema.String },
  ({ value }) => {
    const accepted = safeNext(value);

    if (accepted !== null) {
      expect(new URL(accepted, "https://board.example").origin).toBe(
        "https://board.example"
      );
      expect(accepted.startsWith("//")).toBe(false);
    }
  }
);

it("treats a missing value as no destination", () => {
  expect(safeNext(null)).toBeNull();
  expect(safeNext(Option.getOrUndefined(Option.none<string>()))).toBeNull();
});

it("refuses a script URL", () => {
  expect(safeNext(["java", "script:alert(1)"].join(""))).toBeNull();
});
