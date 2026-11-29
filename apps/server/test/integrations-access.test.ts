// @effect-diagnostics-next-line nodeBuiltinImport:off -- an independent HMAC oracle, so the tests do not verify the code with itself
import { createHmac } from "node:crypto";

import { describe, expect, it } from "@effect/vitest";
import { signupPolicyOf } from "@mighty-board/auth";
import { Board, permits } from "@mighty-board/board";
import { Author } from "@mighty-board/sync/author";
import { InboundEvent } from "@mighty-board/sync/inbound-event";
import { makeSlack } from "@mighty-board/sync/slack";
import { makeTelegram } from "@mighty-board/sync/telegram";
import {
  Clock,
  Duration,
  Effect,
  Layer,
  Redacted,
  Schema,
  Semaphore,
} from "effect";

import { AccessControl } from "../src/access.ts";
import { cryptoLayer } from "../src/crypto.ts";
import { createPerson } from "../src/dev.ts";
import {
  integrationGrants,
  systemLinkGrant,
} from "../src/integrations/access.ts";
import {
  encodeInbound,
  inboundConsumer,
  startInboundSync,
} from "../src/integrations/inbound.ts";
import { noIntegrations } from "../src/integrations/settings.ts";
import type { IntegrationSettings } from "../src/integrations/settings.ts";
import { Sync } from "../src/integrations/sync.ts";
import {
  PUBLIC_URL,
  TestApp,
  bodyOf,
  call,
  sqlLog,
  verifyEmail,
} from "./harness.ts";
import { fakePlatform } from "./platform.ts";

const hmac = (secret: string, data: string) =>
  createHmac("sha256", secret).update(data).digest("hex");

const slackSecret = "slack-secret";

const telegramSecret = "tg-secret";

const settings: IntegrationSettings = {
  ...noIntegrations(PUBLIC_URL),
  deliveryBackoff: Duration.millis(1),
  deliveryRetries: 1,
  links: [{ channel: "mapped", external: "C-MAPPED", provider: "slack" }],
  providers: [
    makeSlack({
      botToken: Redacted.make("xoxb-token"),
      key: "slack",
      signingSecret: Redacted.make(slackSecret),
    }),
    makeTelegram({
      botToken: Redacted.make("123456:ABC-token"),
      key: "telegram",
      secretToken: Redacted.make(telegramSecret),
    }),
  ],
};

const platform = fakePlatform(() => ({
  body: { ok: true, result: { message_id: 900 }, ts: "1727000500.000001" },
  status: 200,
}));

const restricted = {
  access: {
    bootstrap: false,
    grants: "",
    ownerEmails: ["boss@board.test"],
    ownerIds: [],
  },
  signup: signupPolicyOf({ mode: "open", owners: "boss@board.test" }),
};

const Messages = Schema.Struct({
  messages: Schema.Array(Schema.Struct({ origin: Schema.String })),
});

const deliver = (
  name: string,
  headers: Readonly<Record<string, string>>,
  rawBody: string
) =>
  Effect.gen(function* post() {
    const app = yield* TestApp;

    const response = yield* app.handle(
      new Request(`${PUBLIC_URL}/api/v1/integrations/${name}/webhook`, {
        body: rawBody,
        headers: { "content-type": "application/json", ...headers },
        method: "POST",
      })
    );

    yield* (yield* Sync).settled;

    return response.status;
  });

const slackMessage = (channel: string, id: number) =>
  Effect.gen(function* sendSlack() {
    const seconds = Math.round((yield* Clock.currentTimeMillis) / 1000);

    const rawBody = JSON.stringify({
      event: {
        channel,
        text: `slack hello ${id.toString()}`,
        ts: `1727000000.${String(id).padStart(6, "0")}`,
        type: "message",
        user: "U123",
      },
      event_id: `Ev${id.toString()}`,
      type: "event_callback",
    });

    return yield* deliver(
      "slack",
      {
        "x-slack-request-timestamp": String(seconds),
        "x-slack-signature": `v0=${hmac(slackSecret, `v0:${seconds}:${rawBody}`)}`,
      },
      rawBody
    );
  });

const telegramMessage = (chat: number, id: number) =>
  deliver(
    "telegram",
    { "x-telegram-bot-api-secret-token": telegramSecret },
    JSON.stringify({
      message: {
        chat: { id: chat, type: "supergroup" },
        date: 1_727_000_000,
        from: { first_name: "Ada", id: 1001, is_bot: false, username: "ada" },
        message_id: id,
        text: "telegram hello",
      },
      update_id: id,
    })
  );

const ownerToken = createPerson(PUBLIC_URL, {
  email: "boss@board.test",
  name: "boss",
  password: "password1234",
}).pipe(
  Effect.tap(() => verifyEmail("boss@board.test")),
  Effect.map((owner) => owner.token)
);

const originsIn = (token: string, channel: string) =>
  call("message_list", { channel }, { token }).pipe(
    Effect.flatMap((response) =>
      response.status === 200
        ? bodyOf(Messages, response).pipe(
            Effect.map((page) => page.messages.map((entry) => entry.origin))
          )
        : Effect.succeed([])
    )
  );

describe("integration grants are narrow", () => {
  it("give a provider key read, post, react and label on its linked channels and nothing else", () => {
    const policy = {
      grants: integrationGrants(
        [
          { channel: "a", key: "slack" },
          { channel: "b", key: "telegram" },
        ],
        ["slack", "telegram"]
      ),
      owners: [],
    };

    expect(permits(policy, "slack", "a", "post")).toBe(true);
    expect(permits(policy, "slack", "a", "react")).toBe(true);
    expect(permits(policy, "slack", "a", "read")).toBe(true);
    expect(permits(policy, "slack", "a", "manage")).toBe(false);
    expect(permits(policy, "slack", "a", "label")).toBe(true);
    expect(permits(policy, "slack", "b", "post")).toBe(false);
    expect(permits(policy, "telegram", "a", "post")).toBe(false);
  });

  it("ignore links held by a key that is not a configured provider", () => {
    expect(
      integrationGrants([{ channel: "a", key: "rogue" }], ["slack"])
    ).toEqual([]);
  });

  it("give the system actor manage only on configured link channels", () => {
    const policy = {
      grants: systemLinkGrant([
        { channel: "mapped", external: "C1", provider: "slack" },
      ]),
      owners: [],
    };

    expect(permits(policy, "system", "mapped", "manage")).toBe(true);
    expect(permits(policy, "system", "other", "manage")).toBe(false);
  });
});

describe("integrations under the restricted policy", () => {
  it.layer(TestApp.layerRestricted(restricted, settings, platform.layer))(
    "a closed board with an owner",
    (test) => {
      test.effect(
        "webhooks post into linked channels, an unlinked channel posts nothing, and an unlink takes the access away",
        () =>
          Effect.gen(function* linked() {
            const token = yield* ownerToken;
            const board = yield* Board;

            expect(yield* slackMessage("C-MAPPED", 11)).toBe(200);
            expect(yield* originsIn(token, "mapped")).toEqual(["slack"]);

            const linkedSlack = yield* call(
              "integration_link",
              { channel: "ops-slack", external: "C-OPS", provider: "slack" },
              { token }
            );

            const linkedTelegram = yield* call(
              "integration_link",
              { channel: "ops-tg", external: "777", provider: "telegram" },
              { token }
            );

            expect(linkedSlack.status).toBe(200);
            expect(linkedTelegram.status).toBe(200);

            expect(yield* slackMessage("C-OPS", 12)).toBe(200);
            expect(yield* telegramMessage(777, 13)).toBe(200);

            expect(yield* originsIn(token, "ops-slack")).toEqual(["slack"]);
            expect(yield* originsIn(token, "ops-tg")).toEqual(["telegram"]);

            const stuck = yield* board.inspect(
              (state) => state.cursors.get("sync:inbound:slack") ?? 0n
            );

            expect(stuck).toBeGreaterThan(0n);

            expect(yield* slackMessage("C-NOWHERE", 21)).toBe(200);
            expect(yield* originsIn(token, "nowhere")).toEqual([]);

            const unlink = yield* call(
              "integration_unlink",
              { external: "C-OPS", provider: "slack" },
              { token }
            );

            expect(unlink.status).toBe(200);
            expect(yield* slackMessage("C-OPS", 22)).toBe(200);
            expect(yield* originsIn(token, "ops-slack")).toEqual(["slack"]);
          })
      );

      test.effect(
        "the provider key cannot manage or post outside its links",
        () =>
          Effect.gen(function* fenced() {
            const access = yield* AccessControl;
            const board = yield* Board;
            const key = { principal: "slack" };

            expect(access.policy.owners).not.toContain("slack");

            const outside = yield* board
              .post(key, { channel: "private-owner-only", text: "x" })
              .pipe(Effect.flip);

            expect(outside._tag).toBe("forbidden");

            const manage = yield* board
              .integrationLink(key, {
                channel: "mapped",
                external: "C-OTHER",
                provider: "slack",
              })
              .pipe(Effect.flip);

            expect(manage._tag).toBe("forbidden");

            const hook = yield* board
              .webhookCreate(key, { url: "https://example.test/hook" })
              .pipe(Effect.flip);

            expect(hook._tag).toBe("forbidden");
          })
      );
    }
  );
});

const ungranted = Board.layer({ policy: { grants: [], owners: ["ada"] } }).pipe(
  Layer.provide(sqlLog()),
  Layer.provideMerge(cryptoLayer)
);

describe("a refused inbound event stays retryable", () => {
  it.layer(ungranted)("without a grant for the provider key", (test) => {
    test.effect(
      "the cursor holds at the refused event so a restart applies it again",
      () =>
        Effect.gen(function* refused() {
          const board = yield* Board;
          const key = "slack";

          yield* board.integrationLink(
            { principal: "ada" },
            { channel: "held", external: "C-H", provider: key }
          );

          const event = new InboundEvent({
            author: new Author({ id: "U1", isBot: false, name: "Ada" }),
            channel: "C-H",
            dedupeId: "held-1",
            key,
            kind: "message",
            messageId: "held-1",
            occurredAt: 1_727_000_000_000,
            provider: "slack",
            text: "held back",
          });

          yield* board.inboundReceive({
            dedupeId: event.dedupeId,
            key,
            payload: yield* encodeInbound(event).pipe(Effect.orDie),
          });

          const lock = yield* Semaphore.make(1);

          const worker = yield* startInboundSync({ board, key, lock });
          yield* worker.caughtUp;

          expect(
            yield* board.inspect(
              (state) => state.cursors.get(inboundConsumer(key)) ?? 0n
            )
          ).toBe(0n);
          expect(yield* board.inspect((state) => state.messages.size)).toBe(0);
        }).pipe(Effect.scoped)
    );
  });
});
