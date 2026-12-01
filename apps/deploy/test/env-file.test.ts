import { expect, it } from "@effect/vitest";
import { Schema } from "effect";

import { chooseAuthSecret, mergeEnv, readEnvValue } from "../src/env-file.js";

const Key = Schema.String.check(Schema.isPattern(/^[A-Z][A-Z0-9_]{0,8}$/u));

const Value = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9:/._-]{0,10}$/u)
);

const Pair = Schema.Struct({ key: Key, value: Value });

const Pairs = Schema.Array(Pair);

const toText = (pairs: readonly (typeof Pair.Type)[]) =>
  pairs.map(({ key, value }) => `${key}=${value}`).join("\n");

const toOwned = (pairs: readonly (typeof Pair.Type)[]) =>
  Object.fromEntries(pairs.map(({ key, value }) => [key, value]));

it.prop(
  "merging twice with the same setup keys changes nothing",
  { existing: Pairs, owned: Pairs },
  ({ existing, owned }) => {
    const once = mergeEnv(toText(existing), toOwned(owned));
    expect(mergeEnv(once, toOwned(owned))).toBe(once);
  }
);

it.prop(
  "setup's keys win over whatever the file held",
  { existing: Pairs, owned: Pairs },
  ({ existing, owned }) => {
    const merged = mergeEnv(toText(existing), toOwned(owned));

    for (const [key, value] of Object.entries(toOwned(owned))) {
      expect(readEnvValue(merged, key)).toBe(value);
    }
  }
);

it.prop(
  "every line for a key setup does not own survives",
  { existing: Pairs, owned: Pairs },
  ({ existing, owned }) => {
    const ownedKeys = new Set(owned.map(({ key }) => key));
    const merged = mergeEnv(toText(existing), toOwned(owned)).split("\n");

    for (const { key, value } of existing) {
      if (!ownedKeys.has(key)) {
        expect(merged).toContain(`${key}=${value}`);
      }
    }
  }
);

it.prop(
  "an existing AUTH_SECRET is kept and a missing or empty one is replaced",
  {
    current: Value.check(Schema.isMinLength(1)),
    existing: Pairs,
    fresh: Value,
  },
  ({ current, existing, fresh }) => {
    const others = existing.filter(({ key }) => key !== "AUTH_SECRET");
    const withSecret = `${toText(others)}\nAUTH_SECRET=${current}`;
    expect(chooseAuthSecret(withSecret, fresh)).toBe(current);
    expect(chooseAuthSecret(toText(others), fresh)).toBe(fresh);
    expect(chooseAuthSecret(`${toText(others)}\nAUTH_SECRET=`, fresh)).toBe(
      fresh
    );

    const merged = mergeEnv(withSecret, {
      AUTH_SECRET: chooseAuthSecret(withSecret, fresh),
    });

    expect(readEnvValue(merged, "AUTH_SECRET")).toBe(current);
  }
);
