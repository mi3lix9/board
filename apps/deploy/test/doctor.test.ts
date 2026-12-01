import { expect, it } from "@effect/vitest";
import { DateTime, Schema } from "effect";

import { backupFileName, composeAtLeast } from "../src/doctor.js";

const Part = Schema.Int.check(Schema.isBetween({ maximum: 99, minimum: 0 }));

it.prop(
  "compose versions order by major then minor, with or without a leading v",
  { major: Part, minor: Part, patch: Part, prefix: Schema.Literals(["", "v"]) },
  ({ major, minor, patch, prefix }) => {
    const version = `${prefix}${major}.${minor}.${patch}`;
    const atLeast = major > 2 || (major === 2 && minor >= 24);
    expect(composeAtLeast(version, [2, 24])).toBe(atLeast);
  }
);

it.prop(
  "backup names sort by time and have the documented shape",
  {
    first: Schema.Int.check(
      Schema.isBetween({ maximum: 4_000_000_000_000, minimum: 0 })
    ),
    step: Schema.Int.check(
      Schema.isBetween({ maximum: 4_000_000_000_000, minimum: 1000 })
    ),
  },
  ({ first, step }) => {
    const early = backupFileName(
      DateTime.formatIso(DateTime.makeUnsafe(first))
    );

    const late = backupFileName(
      DateTime.formatIso(DateTime.makeUnsafe(first + step))
    );

    expect(early).toMatch(/^board-\d{4}-\d{2}-\d{2}-\d{6}\.sql\.gz$/u);
    expect(early <= late).toBe(true);
  }
);
