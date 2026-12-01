import { DateTime, Effect, Option } from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";

import { Resolutions, resolveAnswers } from "./answers.js";
import { bringUp, compose, removeInactive, services } from "./compose.js";
import {
  backupFileName,
  check,
  composeAtLeast,
  portsToCheck,
} from "./doctor.js";
import type { Check } from "./doctor.js";
import { chooseAuthSecret, mergeEnv, readEnvValue } from "./env-file.js";
import type { Answers, PartialAnswers } from "./model.js";
import { portInUse, resolves } from "./probe.js";
import {
  interactive,
  promptAnswer,
  promptHidden,
  readStdin,
} from "./prompts.js";
import {
  composeProfiles,
  inactiveServices,
  missingSecrets,
  publicUrl,
  renderEnv,
  renderSecretsEnv,
} from "./render.js";
import { Failure, done, failed, waiting } from "./result.js";
import type { Outcome } from "./result.js";
import { SECRETS, parseSecretName, parseSecretValue } from "./secrets.js";
import type { SecretName } from "./secrets.js";
import { Shell } from "./shell.js";
import { State } from "./state.js";

export const guard = <R>(effect: Effect.Effect<Outcome, Failure, R>) =>
  effect.pipe(
    Effect.catchTag("Failure", (failure) => Effect.succeed(failed(failure)))
  );

const secretAsk = (name: SecretName, url: string, domain: string | undefined) =>
  name === "cloudflare-tunnel-token"
    ? `Create a Cloudflare tunnel whose public hostname ${domain ?? "<domain>"} points to http://server:4100, then set ${name} in your own terminal.`
    : `Create a Google OAuth client of type Web application with the authorised redirect URI ${url}/api/auth/callback/google, then set ${name} in your own terminal.`;

const toHex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

const renderSecrets = (answers: Answers) =>
  Effect.gen(function* renderSecretsFile() {
    const state = yield* State;
    const values = yield* state.secretValues;

    const rendered = renderSecretsEnv(answers, values);

    yield* state.ensureDirectory(state.path(".board"), 0o700);
    yield* state.write(
      state.path(".board", "server.env"),
      rendered.server,
      0o600
    );
    yield* state.write(
      state.path(".board", "tunnel.env"),
      rendered.tunnel,
      0o600
    );
  });

const writeEnv = (patch: (existing: string) => Record<string, string>) =>
  Effect.gen(function* writeEnvFile() {
    const state = yield* State;
    const envPath = state.path(".env");
    const existing = Option.getOrElse(yield* state.read(envPath), () => "");

    yield* state.write(envPath, mergeEnv(existing, patch(existing)), 0o600);
  });

const savedAnswersComplete = Effect.gen(function* loadComplete() {
  const state = yield* State;
  const resolution = resolveAnswers({}, yield* state.savedAnswers);

  return yield* Resolutions.$match(resolution, {
    Asks: () =>
      Effect.fail(
        new Failure({
          fix: "`./board setup`",
          message:
            "No complete setup is saved in .board/setup.json. Setup has not run yet.",
        })
      ),
    Complete: ({ answers }) => Effect.succeed(answers),
  });
});

export interface SetupFlags {
  readonly answers: PartialAnswers;
  readonly json: boolean;
}

const mergeAnswers = (
  given: PartialAnswers,
  [first, ...rest]: readonly PartialAnswers[]
): PartialAnswers =>
  first === undefined ? given : mergeAnswers({ ...given, ...first }, rest);

export const setup = (flags: SetupFlags) =>
  guard(
    Effect.gen(function* runSetup() {
      const state = yield* State;
      const saved = yield* state.savedAnswers;
      const prompting = yield* interactive(flags.json);

      const step = (given: PartialAnswers) =>
        Resolutions.$match(resolveAnswers(given, saved), {
          Asks: ({ asks }) =>
            prompting
              ? // oxlint-disable-next-line unicorn/no-array-method-this-argument -- Effect.forEach is not Array#forEach and takes no thisArg.
                Effect.forEach(asks, (ask) => promptAnswer(ask)).pipe(
                  Effect.map((answers) => mergeAnswers(given, answers))
                )
              : Effect.succeed(given),
          Complete: () => Effect.succeed(given),
        });

      const given = yield* step(flags.answers).pipe(Effect.flatMap(step));
      const resolution = resolveAnswers(given, saved);

      if (Resolutions.$is("Asks")(resolution)) {
        return waiting(resolution.asks.map((item) => item.ask).join(" "));
      }

      const { answers } = resolution;

      yield* state.saveAnswers(answers);

      const random = yield* SecureRandom.SecureRandom;
      const fresh = toHex(yield* random.randomBytes(32));

      yield* writeEnv((existing) => ({
        ...renderEnv(answers, readEnvValue(existing, "AUTH_INVITES") ?? ""),
        AUTH_SECRET: chooseAuthSecret(existing, fresh),
      }));

      if (prompting) {
        yield* Effect.forEach(
          missingSecrets(answers, yield* state.secretValues),
          (name) =>
            promptHidden(name).pipe(
              Effect.flatMap((raw) => parseSecretValue(name, raw)),
              Effect.flatMap((value) => state.writeSecret(name, value))
            ),
          { discard: true }
        );
      }

      const [stillMissing] = missingSecrets(answers, yield* state.secretValues);

      if (stillMissing !== undefined) {
        return waiting(
          secretAsk(stillMissing, publicUrl(answers), answers.domain),
          `./board secret set ${stillMissing}`
        );
      }

      yield* renderSecrets(answers);
      yield* removeInactive(inactiveServices(answers));
      yield* bringUp(true);

      const url = publicUrl(answers);

      return done({
        boardUrl: url,
        connect: `claude mcp add --transport http mighty-board ${url}/mcp`,
        mcpUrl: `${url}/mcp`,
        reach: answers.reach,
        signIn: answers.google
          ? `Sign in with Google at ${url}; ${answers.admin} is the owner.`
          : `Sign up at ${url}; the first person to sign up becomes the owner.`,
      });
    })
  );

export const secretSet = (rawName: string) =>
  guard(
    Effect.gen(function* runSecretSet() {
      const state = yield* State;
      const name = yield* parseSecretName(rawName);
      const prompting = yield* interactive(false);
      const raw = yield* prompting ? promptHidden(name) : readStdin;
      const value = yield* parseSecretValue(name, raw);

      yield* state.writeSecret(name, value);

      const resolution = resolveAnswers({}, yield* state.savedAnswers);
      const rendered = Resolutions.$is("Complete")(resolution);

      if (rendered) {
        yield* renderSecrets(resolution.answers);
      }

      return done({ name, rendered });
    })
  );

export const secretList = guard(
  Effect.gen(function* runSecretList() {
    const state = yield* State;
    const values = yield* state.secretValues;

    return done({
      secrets: SECRETS.map(({ about, name }) => ({
        about,
        name,
        set: (values[name] ?? "") !== "",
      })),
    });
  })
);

const noCapture = { code: 1, stderr: "", stdout: "" };

const dockerChecks = Effect.gen(function* runDockerChecks() {
  const shell = yield* Shell;

  const info = yield* shell
    .run("docker", ["info", "--format", "{{.ServerVersion}}"])
    .pipe(Effect.orElseSucceed(() => noCapture));

  const version = yield* shell
    .run("docker", ["compose", "version", "--short"])
    .pipe(Effect.orElseSucceed(() => noCapture));

  return [
    check(
      "docker daemon",
      info.code === 0,
      info.code === 0
        ? `Docker ${info.stdout.trim()}`
        : "the Docker daemon is not reachable",
      "`docker info`"
    ),
    check(
      "docker compose",
      version.code === 0 && composeAtLeast(version.stdout, [2, 24]),
      version.code === 0
        ? `Compose ${version.stdout.trim()}`
        : "the compose plugin is missing",
      "`docker compose version` must report 2.24 or newer: update Docker"
    ),
  ];
});

const portDetail = (inUse: boolean, held: boolean) => {
  if (!inUse) {
    return "free";
  }

  return held ? "held by this compose project" : "in use by another process";
};

const portChecks = (reach: Answers["reach"]) =>
  Effect.gen(function* runPortChecks() {
    const held = yield* services.pipe(
      Effect.map((found) => found.flatMap((service) => service.ports)),
      Effect.orElseSucceed((): readonly number[] => [])
    );

    return yield* Effect.forEach(portsToCheck(reach), (port) =>
      portInUse(port).pipe(
        Effect.map((inUse) =>
          check(
            `port ${port}`,
            !inUse || held.includes(port),
            portDetail(inUse, held.includes(port)),
            `\`ss -ltnp 'sport = :${port}'\` shows the process to stop`
          )
        )
      )
    );
  });

const dnsCheck = (reach: Answers["reach"], domain: string) =>
  resolves(domain).pipe(
    Effect.map((found) =>
      check(
        `dns ${domain}`,
        found,
        found ? "the domain resolves" : "the domain does not resolve",
        reach === "cloudflare"
          ? `add the public hostname \`${domain}\` to the Cloudflare tunnel, which creates its DNS record`
          : `point an A record for \`${domain}\` at this host's public address`
      )
    )
  );

const answerChecks = (answers: Answers) =>
  Effect.gen(function* runAnswerChecks() {
    const state = yield* State;
    const missing = missingSecrets(answers, yield* state.secretValues);

    const dns =
      answers.domain === undefined
        ? []
        : [yield* dnsCheck(answers.reach, answers.domain)];

    return [
      ...(yield* portChecks(answers.reach)),
      ...dns,
      ...(missing.length === 0
        ? [check("secrets", true, "every secret the setup needs is set")]
        : missing.map((name) =>
            check(
              `secret ${name}`,
              false,
              "not set",
              `\`./board secret set ${name}\``
            )
          )),
    ];
  });

export const doctor = guard(
  Effect.gen(function* runDoctor() {
    const state = yield* State;
    const resolution = resolveAnswers({}, yield* state.savedAnswers);
    const docker = yield* dockerChecks;

    const rest: readonly Check[] = yield* Resolutions.$match(resolution, {
      Asks: () =>
        Effect.map(portChecks("local"), (ports) => [
          ...ports,
          check(
            "setup",
            true,
            "setup has not run yet: checked Docker and port 4100 only"
          ),
        ]),
      Complete: ({ answers }) => answerChecks(answers),
    });

    const checks = [...docker, ...rest];
    const failing = checks.filter((item) => !item.ok);

    return failing.length === 0
      ? done({ checks })
      : failed(
          new Failure({
            fix: failing[0]?.fix ?? "`./board doctor`",
            message: `${failing.length} of ${checks.length} checks failed: ${failing.map((item) => item.check).join(", ")}.`,
          }),
          { checks }
        );
  })
);

export const status = guard(
  Effect.gen(function* runStatus() {
    const state = yield* State;
    const envFile = yield* state.read(state.path(".env"));

    if (Option.isNone(envFile)) {
      return yield* new Failure({
        fix: "`./board setup`",
        message: "There is no .env, so nothing has been set up here yet.",
      });
    }

    const found = yield* services;

    const url =
      readEnvValue(envFile.value, "PUBLIC_URL") ?? "http://localhost:4100";

    return done({
      boardUrl: url,
      mcpUrl: `${url}/mcp`,
      services: found.map(({ health, name, state: running }) => ({
        health,
        name,
        state: running,
      })),
    });
  })
);

export const update = guard(
  Effect.gen(function* runUpdate() {
    const state = yield* State;
    const shell = yield* Shell;

    const git = (args: readonly string[], fix: string, what: string) =>
      shell.succeed("git", ["-c", "safe.directory=*", ...args], {
        cwd: state.root,
        fix,
        what,
      });

    const dirty = yield* git(
      ["status", "--porcelain"],
      "`git status`",
      "Checking the working tree"
    );

    if (dirty.stdout.trim() !== "") {
      return yield* new Failure({
        fix: "`git status`, then commit or stash the changes and run `./board update` again",
        message:
          "The working tree has uncommitted changes. An update that pulls over them could lose work.",
      });
    }

    yield* git(
      ["pull", "--ff-only"],
      "on the host, which has your git credentials, run `git pull --ff-only && docker compose up -d --build --wait`",
      "git pull --ff-only"
    );

    const ids = yield* state.hostIds;

    if (Option.isSome(ids)) {
      yield* shell.succeed(
        "chown",
        ["-R", `${ids.value.uid}:${ids.value.gid}`, state.root],
        {
          cwd: state.root,
          fix: "`ls -l` shows who owns the repo files",
          what: "Handing the pulled files back to you",
        }
      );
    }

    yield* compose(["build"], "docker compose build", "`docker compose build`");
    yield* bringUp(false);

    const head = yield* git(
      ["rev-parse", "--short", "HEAD"],
      "`git log -1`",
      "Reading the new commit"
    );

    return done({ head: head.stdout.trim() });
  })
);

const toggleNightly = (enabled: boolean) =>
  Effect.gen(function* runToggle() {
    const state = yield* State;
    const saved = yield* state.savedAnswers;
    const answers = yield* savedAnswersComplete;

    yield* state.ensureDirectory(state.path("backups"), 0o700);
    yield* compose(
      enabled
        ? ["--profile", "backup", "up", "-d", "--wait", "backup"]
        : ["--profile", "backup", "rm", "-sf", "backup"],
      enabled
        ? "Starting the nightly backup service"
        : "Stopping the nightly backup service",
      "`docker compose --profile backup logs backup`"
    );
    yield* state.saveAnswers({ ...saved, nightlyBackups: enabled });
    yield* writeEnv(() => ({
      COMPOSE_PROFILES: composeProfiles({
        ...answers,
        nightlyBackups: enabled,
      }),
    }));

    return done({ nightly: enabled });
  });

const dumpDatabase = Effect.gen(function* runDump() {
  const state = yield* State;
  const shell = yield* Shell;
  const instant = DateTime.formatIso(yield* DateTime.now);

  yield* state.ensureDirectory(state.path("backups"), 0o700);

  const target = state.path("backups", backupFileName(instant));

  const dumped = yield* shell.run(
    "bash",
    [
      "-c",
      'set -o pipefail; docker compose exec -T postgres pg_dump -U mighty_board mighty_board | gzip > "$1"',
      "bash",
      target,
    ],
    { cwd: state.root }
  );

  if (dumped.code !== 0) {
    yield* shell.run("rm", ["-f", target]);

    return yield* new Failure({
      fix: "`docker compose ps postgres` must show it running and healthy",
      message: `pg_dump failed with exit code ${dumped.code}. ${dumped.stderr.trim().split("\n").slice(-3).join(" | ")}`,
    });
  }

  yield* shell.succeed("chmod", ["600", target], {
    fix: "`ls -l backups`",
    what: "Restricting the backup file to you",
  });
  yield* state.own(target);

  const size = yield* shell.succeed("stat", ["-c", "%s", target], {
    fix: "`ls -l backups`",
    what: "Reading the backup size",
  });

  return done({ bytes: Number(size.stdout.trim()), path: target });
});

export const backup = (nightly: Option.Option<boolean>) =>
  guard(
    Option.match(nightly, {
      onNone: () => dumpDatabase,
      onSome: toggleNightly,
    })
  );
