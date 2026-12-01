import { expect, it } from "@effect/vitest";
import {
  ConfigProvider,
  Effect,
  Layer,
  Redacted,
  Result,
  Schema,
} from "effect";

import { AuthConfig, parsePlatforms } from "../src/index.js";

const Id = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,31}$/u));

const BadId = Schema.Literals([
  "",
  "Upper",
  "-leading",
  "has space",
  "under_score",
  "a".repeat(33),
]);

const platformJson = (entries: readonly unknown[]) => JSON.stringify(entries);

interface Extra {
  readonly audience?: string;
  readonly clientId?: string;
  readonly clientSecret?: string;
  readonly domains?: readonly string[];
  readonly issuer?: string;
  readonly name?: string;
  readonly signup?: string;
  readonly trustEmail?: boolean;
}

const entry = (id: string, extra: Extra = {}) => ({
  id,
  issuer: `https://${id}.example`,
  name: id,
  ...extra,
});

const FENCE = /^AUTH_PLATFORMS is invalid: .+\. .+ Fix: .+`.+`/su;

const failureOf = (raw: string) => {
  const parsed = parsePlatforms(raw);

  return Result.isFailure(parsed) ? parsed.failure.message : undefined;
};

it.prop(
  "a valid platform keeps its fields and defaults sign-up to policy",
  { id: Id, name: Schema.String },
  ({ id, name }) => {
    const parsed = parsePlatforms(
      platformJson([entry(id, { name }), entry(`${id}-2`, { signup: "open" })])
    );

    expect(Result.isSuccess(parsed)).toBe(true);

    const [first, second] = Result.isSuccess(parsed) ? parsed.success : [];

    expect(first?.signup).toBe("policy");
    expect(first?.name).toBe(name);
    expect(second?.signup).toBe("open");
  }
);

it.prop("an id outside the pattern is refused", { id: BadId }, ({ id }) => {
  expect(failureOf(platformJson([entry(id)]))).toMatch(FENCE);
});

it.prop("a repeated id is refused", { id: Id }, ({ id }) => {
  const message = failureOf(platformJson([entry(id), entry(id)]));

  expect(message).toMatch(FENCE);
  expect(message).toContain(`"${id}" appears twice`);
});

it("refuses ids the board already signs people in with", () => {
  for (const id of ["credential", "github"]) {
    const message = failureOf(platformJson([entry(id)]));

    expect(message).toMatch(FENCE);
    expect(message).toContain(`id "${id}"`);
  }
});

it("accepts http issuers only for 127.0.0.1 and localhost", () => {
  for (const issuer of ["http://127.0.0.1:9000", "http://localhost:9000/"]) {
    expect(
      Result.isSuccess(parsePlatforms(platformJson([entry("a", { issuer })])))
    ).toBe(true);
  }

  for (const issuer of [
    "http://auth.example",
    "http://127.0.0.1.evil.example",
    "ftp://auth.example",
    "not a url",
  ]) {
    expect(failureOf(platformJson([entry("a", { issuer })]))).toMatch(FENCE);
  }
});

it("keeps the client secret redacted and trims the issuer", () => {
  const parsed = parsePlatforms(
    platformJson([
      entry("a", {
        clientId: "board",
        clientSecret: "s3cret",
        issuer: "https://a.example/",
      }),
    ])
  );

  const [platform] = Result.isSuccess(parsed) ? parsed.success : [];

  expect(platform?.issuer).toBe("https://a.example");
  expect(JSON.stringify(platform?.clientSecret)).not.toContain("s3cret");
  expect(Redacted.value(platform?.clientSecret ?? Redacted.make(""))).toBe(
    "s3cret"
  );
});

it("does not trust a platform's email unless it says so", () => {
  const parsed = parsePlatforms(platformJson([entry("a")]));
  const [platform] = Result.isSuccess(parsed) ? parsed.success : [];

  expect(platform?.trustEmail).toBe(false);
  expect(platform?.domains).toEqual([]);
});

it("keeps trusted email domains in lowercase", () => {
  const parsed = parsePlatforms(
    platformJson([
      entry("a", {
        domains: [" Acme.Example ", "b.acme.test"],
        trustEmail: true,
      }),
    ])
  );

  const [platform] = Result.isSuccess(parsed) ? parsed.success : [];

  expect(platform?.trustEmail).toBe(true);
  expect(platform?.domains).toEqual(["acme.example", "b.acme.test"]);
});

it("refuses domains on a platform whose email is not trusted", () => {
  const message = failureOf(
    platformJson([entry("a", { domains: ["acme.example"] })])
  );

  expect(message).toMatch(FENCE);
  expect(message).toContain("trustEmail");
});

it("refuses a domain that is not a host name", () => {
  for (const domain of [
    "",
    "acme",
    "@acme.example",
    "acme.example/x",
    "a b.example",
  ]) {
    const message = failureOf(
      platformJson([entry("a", { domains: [domain], trustEmail: true })])
    );

    expect(message).toMatch(FENCE);
    expect(message).toContain("domain");
  }
});

it("refuses text that is not a JSON array of platforms", () => {
  for (const raw of [
    "{",
    "{}",
    "[1]",
    '[{"id":"a"}]',
    '[{"id":"a","name":"A","issuer":"https://a.example","signup":"never"}]',
  ]) {
    expect(failureOf(raw)).toMatch(FENCE);
  }

  expect(failureOf("{")).toContain("jaicome");
});

it("treats an empty value as no platforms", () => {
  expect(Result.isSuccess(parsePlatforms("  "))).toBe(true);
});

const configWith = (platforms: string) =>
  AuthConfig.layer.pipe(
    Layer.provide(
      ConfigProvider.layer(
        ConfigProvider.fromEnv({
          env: {
            AUTH_PLATFORMS: platforms,
            AUTH_SECRET: "test-secret-0123456789-abcdefghijklmnopqrstuvwxyz",
            DATABASE_URL: "sqlite::memory:",
            PUBLIC_URL: "http://board.test",
          },
        })
      )
    )
  );

it.effect(
  "startup fails with the fence message for a malformed AUTH_PLATFORMS",
  () =>
    Effect.gen(function* startup() {
      const failure = yield* Effect.flip(
        Effect.scoped(Layer.build(configWith('[{"id":"Bad Id"}]')))
      );

      expect(failure.message).toMatch(FENCE);
    })
);

it.effect("startup reads a valid AUTH_PLATFORMS into the settings", () =>
  Effect.gen(function* startup() {
    const context = yield* Effect.scoped(
      Layer.build(
        configWith(platformJson([entry("jaicome", { audience: "board" })]))
      )
    );

    const settings = yield* Effect.service(AuthConfig).pipe(
      Effect.provide(Layer.succeedContext(context))
    );

    expect(settings.platforms.map((platform) => platform.id)).toEqual([
      "jaicome",
    ]);
  })
);
