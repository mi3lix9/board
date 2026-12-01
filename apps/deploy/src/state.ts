import {
  Config,
  Context,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Schema,
} from "effect";

import { SavedAnswersSchema } from "./model.js";
import type { PartialAnswers } from "./model.js";
import type { SecretValues } from "./render.js";
import { Failure } from "./result.js";
import { SECRETS } from "./secrets.js";
import type { SecretName } from "./secrets.js";

const fail =
  (what: string, target: string) => (cause: { readonly message: string }) =>
    new Failure({
      cause,
      fix: `\`ls -ld ${target}\``,
      message: `Could not ${what} ${target}. ${cause.message}.`,
    });

export class State extends Context.Service<
  State,
  {
    readonly root: string;
    readonly path: (...parts: readonly string[]) => string;
    readonly read: (
      path: string
    ) => Effect.Effect<Option.Option<string>, Failure>;
    readonly write: (
      path: string,
      content: string,
      mode: number
    ) => Effect.Effect<void, Failure>;
    readonly ensureDirectory: (
      path: string,
      mode: number
    ) => Effect.Effect<void, Failure>;
    readonly own: (path: string) => Effect.Effect<void, Failure>;
    readonly savedAnswers: Effect.Effect<PartialAnswers, Failure>;
    readonly saveAnswers: (
      answers: PartialAnswers
    ) => Effect.Effect<void, Failure>;
    readonly secretValues: Effect.Effect<SecretValues, Failure>;
    readonly writeSecret: (
      name: SecretName,
      value: string
    ) => Effect.Effect<void, Failure>;
    readonly hostIds: Effect.Effect<
      Option.Option<{ readonly uid: number; readonly gid: number }>
    >;
  }
>()("@mighty-board/deploy/State") {
  static readonly layer = Layer.effect(
    State,
    Effect.gen(function* makeState() {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = path.resolve(".");

      const uid = yield* Config.option(Config.Int("BOARD_HOST_UID")).pipe(
        Effect.orElseSucceed(() => Option.none<number>())
      );

      const gid = yield* Config.option(Config.Int("BOARD_HOST_GID")).pipe(
        Effect.orElseSucceed(() => Option.none<number>())
      );

      const ids = Option.all({ gid, uid });

      const own = (target: string) =>
        Option.match(ids, {
          onNone: () => Effect.void,
          onSome: ({ gid: g, uid: u }) =>
            fs
              .chown(target, u, g)
              .pipe(Effect.mapError(fail("hand over", target))),
        });

      const pathIn = (...parts: readonly string[]) => path.join(root, ...parts);

      const read = (target: string) =>
        fs.readFileString(target).pipe(
          Effect.asSome,
          Effect.catchReason("PlatformError", "NotFound", () =>
            Effect.succeed(Option.none<string>())
          ),
          Effect.mapError(fail("read", target))
        );

      const ensureDirectory = (target: string, mode: number) =>
        fs
          .makeDirectory(target, { mode, recursive: true })
          .pipe(
            Effect.andThen(fs.chmod(target, mode)),
            Effect.mapError(fail("create", target)),
            Effect.andThen(own(target))
          );

      const write = (target: string, content: string, mode: number) => {
        const temporary = `${target}.tmp`;

        return fs
          .writeFileString(temporary, content, { mode })
          .pipe(
            Effect.andThen(fs.chmod(temporary, mode)),
            Effect.andThen(fs.rename(temporary, target)),
            Effect.mapError(fail("write", target)),
            Effect.andThen(own(target))
          );
      };

      const answersPath = pathIn(".board", "setup.json");

      const savedAnswers = read(answersPath).pipe(
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.succeed<PartialAnswers>({}),
            onSome: (content) =>
              Schema.decodeEffect(SavedAnswersSchema)(content).pipe(
                Effect.mapError(
                  (cause) =>
                    new Failure({
                      cause,
                      fix: "`rm .board/setup.json && ./board setup`",
                      message: `.board/setup.json is not valid saved setup. ${cause.message}.`,
                    })
                )
              ),
          })
        )
      );

      const saveAnswers = (answers: PartialAnswers) =>
        ensureDirectory(pathIn(".board"), 0o700).pipe(
          Effect.andThen(
            Schema.encodeEffect(SavedAnswersSchema)(answers).pipe(
              Effect.mapError(
                (cause) =>
                  new Failure({
                    cause,
                    fix: "`./board setup`",
                    message: `Could not save the setup answers. ${cause.message}.`,
                  })
              )
            )
          ),
          Effect.flatMap((json) => write(answersPath, `${json}\n`, 0o600))
        );

      const secretPath = (name: SecretName) =>
        pathIn(".board", "secrets", name);

      const readSecret = (name: SecretName) =>
        read(secretPath(name)).pipe(
          Effect.map((found) =>
            Option.match(found, {
              onNone: () => [],
              onSome: (value) =>
                value.trim() === "" ? [] : [[name, value.trim()] as const],
            })
          )
        );

      const secretValues = Effect.all(
        SECRETS.map(({ name }) => readSecret(name)),
        { concurrency: "unbounded" }
      ).pipe(Effect.map((groups) => Object.fromEntries(groups.flat())));

      const writeSecret = (name: SecretName, value: string) =>
        ensureDirectory(pathIn(".board"), 0o700).pipe(
          Effect.andThen(ensureDirectory(pathIn(".board", "secrets"), 0o700)),
          Effect.andThen(write(secretPath(name), `${value}\n`, 0o600))
        );

      return State.of({
        ensureDirectory,
        hostIds: Effect.succeed(ids),
        own,
        path: pathIn,
        read,
        root,
        saveAnswers,
        savedAnswers,
        secretValues,
        write,
        writeSecret,
      });
    })
  );
}
