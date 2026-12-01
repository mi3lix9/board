import { expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";

import { SECRETS, parseSecretName, parseSecretValue } from "../src/secrets.js";

const known = SECRETS.map((secret) => secret.name);

const CODE_SPAN = /`[^`]+`/u;

it.effect.prop(
  "known secret names are accepted",
  { name: Schema.Literals(known) },
  ({ name }) =>
    Effect.gen(function* accept() {
      expect(yield* parseSecretName(name)).toBe(name);
    })
);

it.effect.prop(
  "any other name is refused with a fix in a code span",
  { name: Schema.String },
  ({ name }) =>
    Effect.gen(function* refuse() {
      if (known.some((candidate) => candidate === name)) {
        expect(yield* parseSecretName(name)).toBe(name);

        return;
      }

      const failure = yield* parseSecretName(name).pipe(Effect.flip);

      expect(failure.fix).toMatch(CODE_SPAN);
    })
);

it.effect.prop(
  "a one-token value is accepted trimmed",
  {
    padding: Schema.Literals(["", " ", "\n", "\t "]),
    value: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9._-]{1,30}$/u)),
  },
  ({ padding, value }) =>
    Effect.gen(function* accept() {
      expect(
        yield* parseSecretValue(
          "google-client-id",
          `${padding}${value}${padding}`
        )
      ).toBe(value);
    })
);

it.effect.prop(
  "empty values and values with whitespace, quotes or backslashes are refused",
  {
    bad: Schema.Literals([" ", "'", "\\", "\n"]),
    head: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9]{1,8}$/u)),
    tail: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9]{1,8}$/u)),
  },
  ({ bad, head, tail }) =>
    Effect.gen(function* refuse() {
      const inner = yield* parseSecretValue(
        "google-client-secret",
        `${head}${bad}${tail}`
      ).pipe(Effect.flip);

      expect(inner.fix).toMatch(CODE_SPAN);

      const empty = yield* parseSecretValue("google-client-secret", "  ").pipe(
        Effect.flip
      );

      expect(empty.fix).toMatch(CODE_SPAN);
    })
);
