import { Data, Schema } from "effect";

export class Failure extends Schema.TaggedError<
  Failure,
  { readonly brand: unique symbol }
>()("Failure", {
  cause: Schema.optionalKey(Schema.Defect()),
  fix: Schema.String,
  message: Schema.String,
}) {}

export type ResultValue =
  | string
  | number
  | boolean
  | undefined
  | readonly Result[]
  | Result;

export interface Result {
  readonly [key: string]: ResultValue;
}

export type Outcome = Data.TaggedEnum<{
  Done: { readonly result: Result };
  Failed: { readonly error: Failure; readonly result: Result | undefined };
  Waiting: { readonly ask: string; readonly run: string | undefined };
}>;

export const Outcomes = Data.taggedEnum<Outcome>();

export const done = (result: Result = {}): Outcome => Outcomes.Done({ result });

export const failed = (error: Failure, result?: Result): Outcome =>
  Outcomes.Failed({ error, result });

export const waiting = (ask: string, run?: string): Outcome =>
  Outcomes.Waiting({ ask, run });

export const EnvelopeSchema = Schema.Struct({
  command: Schema.String,
  error: Schema.optional(
    Schema.Struct({ fix: Schema.String, message: Schema.String })
  ),
  needs: Schema.optional(
    Schema.Struct({ ask: Schema.String, run: Schema.optional(Schema.String) })
  ),
  ok: Schema.Boolean,
  result: Schema.optional(Schema.Record(Schema.String, Schema.Json)),
  status: Schema.Literals(["done", "failed", "waiting"]),
});

export const toEnvelope = (command: string, outcome: Outcome) =>
  Outcomes.$match(outcome, {
    Done: ({ result }) => ({
      command,
      error: undefined,
      needs: undefined,
      ok: true,
      result,
      status: "done" as const,
    }),
    Failed: ({ error, result }) => ({
      command,
      error: { fix: error.fix, message: error.message },
      needs: undefined,
      ok: false,
      result,
      status: "failed" as const,
    }),
    Waiting: ({ ask, run }) => ({
      command,
      error: undefined,
      needs: { ask, run },
      ok: false,
      result: undefined,
      status: "waiting" as const,
    }),
  });

export const toJsonLine = (command: string, outcome: Outcome) =>
  JSON.stringify(toEnvelope(command, outcome));

export const toExitCode = (outcome: Outcome) =>
  Outcomes.$match(outcome, {
    Done: () => 0,
    Failed: () => 1,
    Waiting: () => 2,
  });

const entries = (result: Result | undefined) =>
  Object.entries(result ?? {}).map(
    ([key, value]) => `${key}: ${JSON.stringify(value)}`
  );

export const toLines = (outcome: Outcome): readonly string[] =>
  Outcomes.$match(outcome, {
    Done: ({ result }) => ["done", ...entries(result)],
    Failed: ({ error, result }) => [
      `failed: ${error.message}`,
      `Fix: ${error.fix}`,
      ...entries(result),
    ],
    Waiting: ({ ask, run }) => [
      `waiting: ${ask}`,
      ...(run === undefined ? [] : [`Run: ${run}`]),
    ],
  });
