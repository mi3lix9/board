// @effect-diagnostics-next-line nodeBuiltinImport:off -- an independent HMAC oracle, so the tests do not verify the code with itself
import { createHmac } from "node:crypto";

import { describe, expect, it } from "@effect/vitest";
import { Board } from "@mighty-board/board";
import { makeGitHub } from "@mighty-board/sync/github";
import { makeLinear } from "@mighty-board/sync/linear";
import { makeSlack } from "@mighty-board/sync/slack";
import { makeTelegram } from "@mighty-board/sync/telegram";
import { Clock, Duration, Effect, Redacted, Schema } from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";

import { noIntegrations } from "../src/integrations/settings.ts";
import type { IntegrationSettings } from "../src/integrations/settings.ts";
import { Sync } from "../src/integrations/sync.ts";
import {
  PUBLIC_URL,
  TestApp,
  bodyOf,
  call,
  newPerson,
  uniqueChannel,
} from "./harness.ts";
import { fakePlatform } from "./platform.ts";
import type { Recorded } from "./platform.ts";

const hmac = (secret: string, data: string) =>
  createHmac("sha256", secret).update(data).digest("hex");

const secrets = {
  github: "gh-secret",
  linear: "lin-secret",
  slack: "slack-secret",
  telegram: "tg-secret",
};

const botToken = "123456:ABC-token";

const settings: IntegrationSettings = {
  ...noIntegrations(PUBLIC_URL),
  deliveryBackoff: Duration.millis(1),
  deliveryRetries: 1,
  links: [{ channel: "seeded", external: "C-SEED", provider: "slack" }],
  providers: [
    makeSlack({
      botToken: Redacted.make("xoxb-token"),
      key: "slack",
      signingSecret: Redacted.make(secrets.slack),
    }),
    makeLinear({
      apiKey: Redacted.make("lin_api"),
      key: "linear",
      webhookSecret: Redacted.make(secrets.linear),
    }),
    makeGitHub({
      key: "github",
      token: Redacted.make("ghp_token"),
      webhookSecret: Redacted.make(secrets.github),
    }),
    makeTelegram({
      botToken: Redacted.make(botToken),
      key: "telegram",
      secretToken: Redacted.make(secrets.telegram),
    }),
  ],
  telegram: {
    botToken: Redacted.make(botToken),
    key: "telegram",
    secretToken: Redacted.make(secrets.telegram),
  },
};

const platformReply = (request: Recorded) => {
  if (request.url.includes("slack.com")) {
    return {
      body: {
        channel:
          /"channel":"(?<channel>[^"]+)"/u.exec(request.body ?? "")?.groups
            ?.channel ?? "",
        ok: true,
        ts: "1727000500.000001",
      },
      status: 200,
    };
  }

  if (request.url.includes("linear.app")) {
    return {
      body: {
        data: { commentCreate: { comment: { id: "c-bot" }, success: true } },
      },
      status: 200,
    };
  }

  if (request.url.includes("github.com")) {
    return { body: { id: 777 }, status: 201 };
  }

  return { body: { ok: true, result: { message_id: 900 } }, status: 200 };
};

const platform = fakePlatform(platformReply);

const Message = Schema.Struct({
  by: Schema.Struct({
    principal: Schema.String,
    profile: Schema.optional(Schema.String),
  }),
  deleted: Schema.Boolean,
  id: Schema.String,
  labels: Schema.Record(Schema.String, Schema.String),
  origin: Schema.String,
  re: Schema.NullOr(Schema.String),
  text: Schema.String,
});

const Messages = Schema.Struct({ messages: Schema.Array(Message) });

interface Signed {
  readonly headers: Readonly<Record<string, string>>;
  readonly rawBody: string;
}

const pad = (n: number) => String(n).padStart(6, "0");

interface Scenario {
  readonly echo: (ext: string, n: number) => Effect.Effect<Signed>;
  readonly expectOutbound: (request: Recorded, ext: string, n: number) => void;
  readonly external: (n: number) => string;
  readonly key: string;
  readonly outboundMatches: (request: Recorded, ext: string) => boolean;
  readonly reply: (ext: string, n: number) => Effect.Effect<Signed>;
  readonly root: (ext: string, n: number) => Effect.Effect<Signed>;
}

const jsonBody = (value: Schema.Json) => JSON.stringify(value);

const slack: Scenario = {
  echo: (ext, n) =>
    slackSigned(
      {
        channel: ext,
        text: "bot echo",
        ts: "1727000500.000001",
        type: "message",
        user: "U999",
      },
      n
    ),
  expectOutbound: (request, ext, n) => {
    expect(request.url).toBe("https://slack.com/api/chat.postMessage");
    expect(request.json).toMatchObject({
      channel: ext,
      thread_ts: `1727000000.${pad(n)}`,
    });
    expect(JSON.stringify(request.json)).toContain("board answer");
  },
  external: (n) => `C${pad(n)}`,
  key: "slack",
  outboundMatches: (request, ext) =>
    request.url.includes("slack.com") &&
    JSON.stringify(request.json).includes(ext),
  reply: (ext, n) =>
    slackSigned(
      {
        channel: ext,
        text: "slack reply",
        thread_ts: `1727000000.${pad(n)}`,
        ts: `1727000001.${pad(n)}`,
        type: "message",
        user: "U222",
      },
      n + 1
    ),
  root: (ext, n) =>
    slackSigned(
      {
        channel: ext,
        text: "hello from slack",
        ts: `1727000000.${pad(n)}`,
        type: "message",
        user: "U111",
      },
      n
    ),
};

const slackSigned = (event: Readonly<Record<string, Schema.Json>>, n: number) =>
  Effect.gen(function* signSlack() {
    const seconds = Math.round((yield* Clock.currentTimeMillis) / 1000);

    const rawBody = jsonBody({
      event,
      event_id: `Ev${pad(n)}${JSON.stringify(event.ts)}`,
      type: "event_callback",
    });

    return {
      headers: {
        "x-slack-request-timestamp": String(seconds),
        "x-slack-signature": `v0=${hmac(secrets.slack, `v0:${seconds}:${rawBody}`)}`,
      },
      rawBody,
    } satisfies Signed;
  });

const linearSigned = (payload: Readonly<Record<string, Schema.Json>>) =>
  Effect.gen(function* signLinear() {
    const now = yield* Clock.currentTimeMillis;
    const rawBody = jsonBody({ ...payload, webhookTimestamp: now });

    return {
      headers: { "linear-signature": hmac(secrets.linear, rawBody) },
      rawBody,
    } satisfies Signed;
  });

const comment = (
  ext: string,
  n: number,
  id: string,
  body: string,
  user: string
) =>
  linearSigned({
    action: "create",
    actor: { id: user, name: user },
    data: {
      body,
      createdAt: "2024-09-22T10:13:20.000Z",
      id,
      issue: { id: `iss-${pad(n)}`, teamId: ext },
      issueId: `iss-${pad(n)}`,
      userId: user,
    },
    type: "Comment",
    webhookId: `wh-${id}`,
  });

const linear: Scenario = {
  echo: (ext, n) => comment(ext, n, "c-bot", "bot echo", "u-app"),
  expectOutbound: (request, _ext, n) => {
    expect(request.url).toBe("https://api.linear.app/graphql");
    expect(request.json).toMatchObject({
      variables: { input: { issueId: `iss-${pad(n)}` } },
    });
    expect(JSON.stringify(request.json)).toContain("board answer");
  },
  external: (n) => `team-${pad(n)}`,
  key: "linear",
  outboundMatches: (request, ext) =>
    request.url.includes("linear.app") &&
    JSON.stringify(request.json).includes(`iss-${ext.slice(5)}`),
  reply: (ext, n) => comment(ext, n, `c-${pad(n)}`, "linear reply", "u-bob"),
  root: (ext, n) =>
    linearSigned({
      action: "create",
      actor: { id: "u-ada", name: "Ada" },
      data: {
        createdAt: "2024-09-22T10:13:20.000Z",
        description: "Steps to reproduce",
        id: `iss-${pad(n)}`,
        teamId: ext,
        title: "Login fails",
        userId: "u-ada",
      },
      type: "Issue",
      webhookId: `wh-iss-${pad(n)}`,
    }),
};

const githubSigned = (
  payload: Readonly<Record<string, Schema.Json>>,
  event: string,
  delivery: string
) => {
  const rawBody = jsonBody(payload);

  return Effect.succeed({
    headers: {
      "x-github-delivery": delivery,
      "x-github-event": event,
      "x-hub-signature-256": `sha256=${hmac(secrets.github, rawBody)}`,
    },
    rawBody,
  } satisfies Signed);
};

const issueFor = (n: number) => ({
  number: n,
  title: "Crash on save",
  user: { login: "ada" },
});

const github: Scenario = {
  echo: (ext, n) =>
    githubSigned(
      {
        action: "created",
        comment: {
          body: "bot echo",
          created_at: "2024-09-22T10:14:00Z",
          id: 777,
          updated_at: "2024-09-22T10:14:00Z",
          user: { login: "someone-bot" },
        },
        issue: issueFor(n),
        repository: { full_name: ext },
        sender: { login: "someone-bot" },
      },
      "issue_comment",
      `d-echo-${pad(n)}`
    ),
  expectOutbound: (request, ext, n) => {
    expect(request.url).toBe(
      `https://api.github.com/repos/${ext}/issues/${n}/comments`
    );
    expect(JSON.stringify(request.json)).toContain("board answer");
  },
  external: (n) => `acme/repo${pad(n)}`,
  key: "github",
  outboundMatches: (request, ext) => request.url.includes(`/repos/${ext}/`),
  reply: (ext, n) =>
    githubSigned(
      {
        action: "created",
        comment: {
          body: "github reply",
          created_at: "2024-09-22T10:14:00Z",
          id: 9000 + n,
          updated_at: "2024-09-22T10:14:00Z",
          user: { login: "bob" },
        },
        issue: issueFor(n),
        repository: { full_name: ext },
        sender: { login: "bob" },
      },
      "issue_comment",
      `d-reply-${pad(n)}`
    ),
  root: (ext, n) =>
    githubSigned(
      {
        action: "opened",
        issue: {
          body: "It crashes.",
          created_at: "2024-09-22T10:13:20Z",
          number: n,
          title: "Crash on save",
          user: { login: "ada" },
        },
        repository: { full_name: ext },
        sender: { login: "ada" },
      },
      "issues",
      `d-root-${pad(n)}`
    ),
};

const telegramSigned = (payload: Readonly<Record<string, Schema.Json>>) =>
  Effect.succeed({
    headers: { "x-telegram-bot-api-secret-token": secrets.telegram },
    rawBody: jsonBody(payload),
  } satisfies Signed);

const person = { first_name: "Ada", id: 1001, is_bot: false, username: "ada" };

const telegram: Scenario = {
  echo: (ext, n) =>
    telegramSigned({
      message: {
        chat: { id: Number(ext), type: "supergroup" },
        date: 1_727_000_100,
        from: { id: 4242, is_bot: false, username: "relay" },
        message_id: 900,
        text: "bot echo",
      },
      update_id: n + 900,
    }),
  expectOutbound: (request, ext) => {
    expect(request.url).toBe(
      `https://api.telegram.org/bot${botToken}/sendMessage`
    );
    expect(request.json).toMatchObject({
      chat_id: Number(ext),
      reply_parameters: { message_id: 10 },
    });
    expect(JSON.stringify(request.json)).toContain("board answer");
  },
  external: (n) => String(-(1_000_000 + n)),
  key: "telegram",
  outboundMatches: (request, ext) =>
    request.url.includes("api.telegram.org") &&
    JSON.stringify(request.json).includes(ext),
  reply: (ext, n) =>
    telegramSigned({
      message: {
        chat: { id: Number(ext), type: "supergroup" },
        date: 1_727_000_010,
        from: { ...person, id: 1002, username: "bob" },
        message_id: 12,
        reply_to_message: { message_id: 10 },
        text: "telegram reply",
      },
      update_id: n + 1,
    }),
  root: (ext, n) =>
    telegramSigned({
      message: {
        chat: { id: Number(ext), type: "supergroup" },
        date: 1_727_000_000,
        from: person,
        message_id: 10,
        text: "hello from telegram",
      },
      update_id: n,
    }),
};

const deliver = (name: string, signed: Signed) =>
  Effect.gen(function* post() {
    const app = yield* TestApp;
    const sync = yield* Sync;

    const response = yield* app.handle(
      new Request(`${PUBLIC_URL}/api/v1/integrations/${name}/webhook`, {
        body: signed.rawBody,
        headers: { "content-type": "application/json", ...signed.headers },
        method: "POST",
      })
    );

    yield* sync.settled;

    return response;
  });

const messagesOf = (token: string, channel: string) =>
  call("message_list", { channel }, { token }).pipe(
    Effect.flatMap((response) => bodyOf(Messages, response)),
    Effect.map((page) => page.messages)
  );

describe("integrations, in process against the composed server", () => {
  it.layer(TestApp.layerWith(settings, platform.layer))("webhooks", (test) => {
    for (const scenario of [slack, linear, github, telegram]) {
      test.effect(
        `${scenario.key}: a signed webhook posts, a redelivery dedupes, a board reply goes out once, the echo is ignored`,
        () =>
          Effect.gen(function* flow() {
            const random = yield* SecureRandom.SecureRandom;
            const n = yield* random.intBetween(10, 900_000);
            const { token } = yield* newPerson(`${scenario.key}-person`);
            const channel = yield* uniqueChannel(scenario.key);
            const ext = scenario.external(n);

            const linked = yield* call(
              "integration_link",
              { channel, external: ext, provider: scenario.key },
              { token }
            );

            expect(linked.status).toBe(200);

            const root = yield* scenario.root(ext, n);
            const accepted = yield* deliver(scenario.key, root);

            expect(accepted.status).toBe(200);

            const posted = yield* messagesOf(token, channel);

            expect(posted).toHaveLength(1);
            expect(posted[0]?.origin).toBe(scenario.key);
            expect(posted[0]?.by.principal).toBe(scenario.key);
            expect(posted[0]?.by.profile?.startsWith(`${scenario.key}:`)).toBe(
              true
            );
            expect(posted[0]?.labels["sync.source"]).toBe(scenario.key);

            yield* deliver(scenario.key, root);

            expect(yield* messagesOf(token, channel)).toHaveLength(1);

            const threaded = yield* deliver(
              scenario.key,
              yield* scenario.reply(ext, n)
            );

            expect(threaded.status).toBe(200);

            const afterReply = yield* messagesOf(token, channel);
            const rootId = posted[0]?.id ?? "";

            expect(afterReply).toHaveLength(2);
            expect(afterReply.find((entry) => entry.id !== rootId)?.re).toBe(
              rootId
            );

            const before = platform.requests.filter((request) =>
              scenario.outboundMatches(request, ext)
            ).length;

            expect(before).toBe(0);

            const answered = yield* call(
              "message_reply",
              { text: "board answer", to: rootId },
              { token }
            );

            expect(answered.status).toBe(200);
            yield* (yield* Sync).settled;

            const sent = platform.requests.filter((request) =>
              scenario.outboundMatches(request, ext)
            );

            expect(sent).toHaveLength(1);

            for (const request of sent) {
              scenario.expectOutbound(request, ext, n);
            }

            yield* deliver(scenario.key, yield* scenario.echo(ext, n));

            expect(yield* messagesOf(token, channel)).toHaveLength(3);
            expect(
              platform.requests.filter((request) =>
                scenario.outboundMatches(request, ext)
              )
            ).toHaveLength(1);
          })
      );

      test.effect(
        `${scenario.key}: a bad signature is answered 401 and posts nothing`,
        () =>
          Effect.gen(function* refused() {
            const random = yield* SecureRandom.SecureRandom;
            const n = yield* random.intBetween(10, 900_000);
            const { token } = yield* newPerson(`${scenario.key}-intruder`);
            const channel = yield* uniqueChannel(scenario.key);
            const ext = scenario.external(n);

            yield* call(
              "integration_link",
              { channel, external: ext, provider: scenario.key },
              { token }
            );

            const signed = yield* scenario.root(ext, n);

            const tampered = {
              headers: signed.headers,
              rawBody: signed.rawBody
                .replace("hello", "HELLO")
                .replace("Login", "LOGIN")
                .replace("Crash", "CRASH"),
            };

            const response =
              scenario.key === "telegram"
                ? yield* deliver(scenario.key, {
                    headers: { "x-telegram-bot-api-secret-token": "wrong" },
                    rawBody: signed.rawBody,
                  })
                : yield* deliver(scenario.key, tampered);

            expect(response.status).toBe(401);
            expect(yield* messagesOf(token, channel)).toHaveLength(0);
          })
      );
    }

    test.effect(
      "an acknowledged webhook is already stored in the board log",
      () =>
        Effect.gen(function* acknowledged() {
          const app = yield* TestApp;
          const board = yield* Board;
          const random = yield* SecureRandom.SecureRandom;
          const n = yield* random.intBetween(10, 900_000);
          const { token } = yield* newPerson("durable-person");
          const channel = yield* uniqueChannel("durable");
          const ext = slack.external(n);

          yield* call(
            "integration_link",
            { channel, external: ext, provider: "slack" },
            { token }
          );

          const signed = yield* slack.root(ext, n);
          const before = yield* board.inspect((state) => state.inbound.size);

          const response = yield* app.handle(
            new Request(`${PUBLIC_URL}/api/v1/integrations/slack/webhook`, {
              body: signed.rawBody,
              headers: {
                "content-type": "application/json",
                ...signed.headers,
              },
              method: "POST",
            })
          );

          expect(response.status).toBe(200);
          expect(yield* board.inspect((state) => state.inbound.size)).toBe(
            before + 1
          );

          yield* (yield* Sync).settled;

          expect(yield* messagesOf(token, channel)).toHaveLength(1);
        })
    );

    test.effect("slack answers the url_verification challenge", () =>
      Effect.gen(function* challenge() {
        const signed = yield* slackSigned(
          { challenge: "abc123", type: "url_verification" },
          1
        );

        const body = JSON.stringify({
          challenge: "abc123",
          type: "url_verification",
        });

        const seconds = signed.headers["x-slack-request-timestamp"] ?? "";

        const response = yield* deliver("slack", {
          headers: {
            "x-slack-request-timestamp": seconds,
            "x-slack-signature": `v0=${hmac(secrets.slack, `v0:${seconds}:${body}`)}`,
          },
          rawBody: body,
        });

        expect(response.status).toBe(200);
        expect(yield* Effect.promise(() => response.text())).toBe("abc123");
      })
    );

    test.effect(
      "a link from the environment map is listed and a webhook for an unknown provider is a 404",
      () =>
        Effect.gen(function* seeded() {
          const { token } = yield* newPerson("lister");
          const listed = yield* call("integration_list", {}, { token });

          const links = yield* bodyOf(
            Schema.Array(
              Schema.Struct({
                channel: Schema.String,
                external: Schema.String,
                provider: Schema.String,
              })
            ),
            listed
          );

          expect(links).toContainEqual({
            channel: "seeded",
            external: "C-SEED",
            provider: "slack",
          });

          const missing = yield* deliver("nope", {
            headers: {},
            rawBody: "{}",
          });

          expect(missing.status).toBe(404);
        })
    );

    test.effect(
      "integration_providers lists webhook urls and telegram_set_webhook calls setWebhook",
      () =>
        Effect.gen(function* providers() {
          const { token } = yield* newPerson("admin");

          const listed = yield* bodyOf(
            Schema.Array(
              Schema.Struct({
                configured: Schema.Boolean,
                name: Schema.String,
                webhookUrl: Schema.String,
              })
            ),
            yield* call("integration_providers", {}, { token })
          );

          expect(listed.map((entry) => [entry.name, entry.configured])).toEqual(
            [
              ["slack", true],
              ["linear", true],
              ["github", true],
              ["telegram", true],
            ]
          );
          expect(listed[0]?.webhookUrl).toBe(
            `${PUBLIC_URL}/api/v1/integrations/slack/webhook`
          );

          const set = yield* call("telegram_set_webhook", {}, { token });

          expect(set.status).toBe(200);

          const request = platform.requests.find((entry) =>
            entry.url.endsWith("/setWebhook")
          );

          expect(request?.json).toMatchObject({
            secret_token: secrets.telegram,
            url: `${PUBLIC_URL}/api/v1/integrations/telegram/webhook`,
          });
        })
    );
  });
});
