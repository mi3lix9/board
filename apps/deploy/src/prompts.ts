import { Effect, Redacted, Schema, Stdio, Stream } from "effect";
import { Prompt } from "effect/cli";

import type { Ask } from "./answers.js";
import { PartialAnswersSchema } from "./model.js";
import { Failure } from "./result.js";

const quit = (what: string) => (cause: unknown) =>
  new Failure({
    cause,
    fix: "`./board setup`",
    message: `Could not read ${what} from the terminal. The prompt was closed before an answer was given.`,
  });

export const interactive = (json: boolean) =>
  Effect.gen(function* detectTerminal() {
    const stdio = yield* Stdio.Stdio;

    const [stdin, stdout] = yield* Effect.all([
      stdio.stdinIsTerminal,
      stdio.stdoutIsTerminal,
    ]);

    return !json && stdin && stdout;
  });

const promptFor = (ask: Ask): Prompt.Prompt<string | boolean> => {
  const message = ask.ask.replace(/ Pass it with .*$/u, "");

  return ask.field === "google"
    ? Prompt.Confirm({ initial: true, message })
    : Prompt.String({ message }).pipe(Prompt.map((value) => value.trim()));
};

export const promptAnswer = (ask: Ask) =>
  Prompt.run(promptFor(ask)).pipe(
    Effect.mapError(quit(ask.field)),
    Effect.flatMap((value) =>
      Schema.decodeEffect(PartialAnswersSchema)({
        [ask.field]: value,
      }).pipe(
        Effect.mapError(
          (cause) =>
            new Failure({
              cause,
              fix: `\`./board setup ${ask.flag} <value>\``,
              message: `The answer for ${ask.field} is not valid. ${cause.message}.`,
            })
        )
      )
    )
  );

export const promptHidden = (message: string) =>
  Prompt.run(Prompt.Hidden({ message })).pipe(
    Effect.map(Redacted.value),
    Effect.mapError(quit("the secret"))
  );

export const readStdin = Effect.gen(function* readAllStdin() {
  const stdio = yield* Stdio.Stdio;

  return yield* stdio.stdin.pipe(Stream.decodeText, Stream.mkString);
}).pipe(
  Effect.mapError(
    (cause) =>
      new Failure({
        fix: '`printf %s "$TOKEN" | ./board secret set <name>`',
        message: `Could not read the secret from standard input. ${cause.message}.`,
      })
  )
);
