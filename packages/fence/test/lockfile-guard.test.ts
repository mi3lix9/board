import { BunServices } from "@effect/platform-bun";
import { expect, it } from "@effect/vitest";
import { Effect, FileSystem, Path, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const RootManifest = Schema.fromJsonString(
  Schema.Struct({
    packageManager: Schema.String,
    scripts: Schema.Struct({ "lockfile:check": Schema.String }),
  })
);

it.layer(BunServices.layer)("lockfile guard", (test) => {
  test.effect(
    "rejects a stale lockfile even with a warm install cache, without repairing it",
    () =>
      Effect.gen(function* verifiesFrozenLockfileGuard() {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const root = path.resolve(import.meta.dirname, "../../..");
        const directory = yield* fileSystem.makeTempDirectoryScoped();

        const manifest = yield* Schema.decodeEffect(RootManifest)(
          yield* fileSystem.readFileString(path.join(root, "package.json"))
        );

        yield* fileSystem.writeFileString(
          path.join(directory, "package.json"),
          JSON.stringify({
            devDependencies: { "warm-fixture": "file:./warm-fixture" },
            name: "lockfile-guard-fixture",
            packageManager: manifest.packageManager,
            private: true,
          })
        );

        yield* fileSystem.makeDirectory(path.join(directory, "warm-fixture"));
        yield* fileSystem.writeFileString(
          path.join(directory, "warm-fixture/package.json"),
          JSON.stringify({ name: "warm-fixture", version: "1.0.0" })
        );

        const installed = yield* spawner.exitCode(
          ChildProcess.make("bun", ["install", "--ignore-scripts"], {
            cwd: directory,
          })
        );

        expect(installed).toBe(0);

        const lockfile = path.join(directory, "bun.lock");
        const valid = yield* fileSystem.readFileString(lockfile);

        const guard = ChildProcess.make(
          "bash",
          ["-c", manifest.scripts["lockfile:check"]],
          { cwd: directory }
        );

        expect(yield* spawner.exitCode(guard)).toBe(0);
        expect(yield* fileSystem.readFileString(lockfile)).toBe(valid);

        yield* fileSystem.makeDirectory(path.join(directory, "extra-fixture"));
        yield* fileSystem.writeFileString(
          path.join(directory, "extra-fixture/package.json"),
          JSON.stringify({ name: "extra-fixture", version: "1.0.0" })
        );

        yield* fileSystem.writeFileString(
          path.join(directory, "package.json"),
          JSON.stringify({
            devDependencies: {
              "extra-fixture": "file:./extra-fixture",
              "warm-fixture": "file:./warm-fixture",
            },
            name: "lockfile-guard-fixture",
            packageManager: manifest.packageManager,
            private: true,
          })
        );

        expect(yield* spawner.exitCode(guard)).not.toBe(0);
        expect(yield* fileSystem.readFileString(lockfile)).toBe(valid);
      })
  );
});
