import { expect, it } from "@effect/vitest";
import { Schema } from "effect";

import {
  EnvelopeSchema,
  Failure,
  done,
  failed,
  toExitCode,
  toJsonLine,
  toLines,
  waiting,
} from "../src/result.js";
import type { Outcome } from "../src/result.js";

const Kind = Schema.Literals(["done", "failed", "waiting"]);

const build = (
  kind: typeof Kind.Type,
  first: string,
  second: string,
  third: string | undefined
): Outcome => {
  switch (kind) {
    case "done": {
      return done({ first, second });
    }

    case "failed": {
      return failed(new Failure({ fix: `\`${second}\``, message: first }), {
        third,
      });
    }

    case "waiting": {
      return waiting(first, third);
    }

    default: {
      return kind satisfies never;
    }
  }
};

const Arbitraries = {
  first: Schema.String,
  kind: Kind,
  second: Schema.String,
  third: Schema.UndefinedOr(Schema.String),
};

it.prop(
  "done exits 0, failed exits 1 and waiting exits 2",
  Arbitraries,
  ({ first, kind, second, third }) => {
    const outcome = build(kind, first, second, third);
    expect(toExitCode(outcome)).toBe({ done: 0, failed: 1, waiting: 2 }[kind]);
  }
);

it.prop(
  "every outcome prints one JSON line that decodes as the envelope",
  Arbitraries,
  ({ first, kind, second, third }) => {
    const outcome = build(kind, first, second, third);
    const line = toJsonLine("doctor", outcome);
    expect(line).not.toContain("\n");
    const decoded = Schema.decodeUnknownSync(EnvelopeSchema)(JSON.parse(line));
    expect(decoded.command).toBe("doctor");
    expect(decoded.status).toBe(kind);
    expect(decoded.ok).toBe(kind === "done");
    expect(decoded.error !== undefined).toBe(kind === "failed");
    expect(decoded.needs !== undefined).toBe(kind === "waiting");
  }
);

it.prop(
  "a waiting outcome passes its ask and run through word for word",
  { ask: Schema.String, run: Schema.UndefinedOr(Schema.String) },
  ({ ask, run }) => {
    const decoded = Schema.decodeUnknownSync(EnvelopeSchema)(
      JSON.parse(toJsonLine("setup", waiting(ask, run)))
    );

    expect(decoded.needs?.ask).toBe(ask);
    expect(decoded.needs?.run).toBe(run);
    expect(toLines(waiting(ask, run))[0]).toBe(`waiting: ${ask}`);
  }
);
