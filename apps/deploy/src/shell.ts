import { Context, Effect, Layer, Stream } from "effect";
import type { PlatformError } from "effect/PlatformError";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { Failure } from "./result.js";

export interface Captured {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface RunOptions {
  readonly cwd?: string;
  readonly fix?: string;
}

const text = (stream: Stream.Stream<Uint8Array, PlatformError>) =>
  stream.pipe(Stream.decodeText, Stream.mkString);

export const tail = (output: string, lines = 8) =>
  output.trim().split("\n").slice(-lines).join(" | ");

export class Shell extends Context.Service<
  Shell,
  {
    readonly run: (
      command: string,
      args: readonly string[],
      options?: RunOptions
    ) => Effect.Effect<Captured, Failure>;
    readonly succeed: (
      command: string,
      args: readonly string[],
      options: RunOptions & { readonly fix: string; readonly what: string }
    ) => Effect.Effect<Captured, Failure>;
  }
>()("@mighty-board/deploy/Shell") {
  static readonly layer = Layer.effect(
    Shell,
    Effect.gen(function* makeShell() {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

      const run = (
        command: string,
        args: readonly string[],
        options: RunOptions = {}
      ): Effect.Effect<Captured, Failure> =>
        Effect.scoped(
          Effect.gen(function* runCommand() {
            const handle = yield* spawner.spawn(
              ChildProcess.make(command, [...args], {
                cwd: options.cwd,
                stdin: "ignore",
              })
            );

            const [stdout, stderr, code] = yield* Effect.all(
              [text(handle.stdout), text(handle.stderr), handle.exitCode],
              { concurrency: "unbounded" }
            );

            return { code, stderr, stdout };
          })
        ).pipe(
          Effect.mapError(
            (cause) =>
              new Failure({
                cause,
                fix: options.fix ?? "`docker version`",
                message: `Could not run ${command}. ${cause.message}.`,
              })
          )
        );

      const succeed = (
        command: string,
        args: readonly string[],
        options: RunOptions & { readonly fix: string; readonly what: string }
      ) =>
        run(command, args, options).pipe(
          Effect.filterOrFail(
            (captured) => captured.code === 0,
            (captured) =>
              new Failure({
                fix: options.fix,
                message: `${options.what} failed with exit code ${captured.code}. ${tail(captured.stderr === "" ? captured.stdout : captured.stderr)}`,
              })
          )
        );

      return Shell.of({ run, succeed });
    })
  );
}
