import { expect, it } from "@effect/vitest";
import { Effect, Redacted, Schema } from "effect";
import * as TestClock from "effect/testing/TestClock";

import { ExternalRef } from "../src/external-ref.ts";
import { linearEndpoint, makeLinear } from "../src/linear.ts";
import { OutboundMessage } from "../src/outbound-message.ts";
import commentCreate from "./fixtures/linear/comment_create.json" with { type: "json" };
import commentRemove from "./fixtures/linear/comment_remove.json" with { type: "json" };
import commentReply from "./fixtures/linear/comment_reply.json" with { type: "json" };
import commentUpdate from "./fixtures/linear/comment_update.json" with { type: "json" };
import issueCreate from "./fixtures/linear/issue_create.json" with { type: "json" };
import ownComment from "./fixtures/linear/own_comment.json" with { type: "json" };
import projectUpdate from "./fixtures/linear/project_update.json" with { type: "json" };
import { eventsOf, fakePlatform, flipChar, hmac, webhook } from "./support.ts";
import type { Json } from "./support.ts";

const secret = "linear-secret";

const apiKey = "lin_api_secret";

const linear = makeLinear({
  apiKey: Redacted.make(apiKey),
  key: "linear",
  selfUserId: "u-app",
  webhookSecret: Redacted.make(secret),
});

const hookTime = 1_727_000_000_000;

const signed = (payload: Json, key = secret) => {
  const rawBody = JSON.stringify(payload);

  return { headers: { "linear-signature": hmac(key, rawBody) }, rawBody };
};

it.effect.prop(
  "a webhook signed with the secret verifies and any mutated byte fails",
  { index: Schema.Int, secret: Schema.NonEmptyString, text: Schema.String },
  ({ index, secret: key, text }) =>
    Effect.gen(function* check() {
      const provider = makeLinear({
        apiKey: Redacted.make(apiKey),
        key: "linear",
        webhookSecret: Redacted.make(key),
      });

      yield* TestClock.setTime(hookTime);
      const request = signed({ text, webhookTimestamp: hookTime }, key);
      yield* provider.verify(request);

      const failure = yield* Effect.flip(
        provider.verify({
          ...request,
          rawBody: flipChar(request.rawBody, Math.abs(index)),
        })
      );

      expect(failure._tag).toBe("SignatureInvalid");
    }),
  { arbitrary: { runs: 60 } }
);

it.effect(
  "rejects a missing signature, a wrong secret, and a missing timestamp",
  () =>
    Effect.gen(function* check() {
      yield* TestClock.setTime(hookTime);
      const missing = yield* Effect.flip(linear.verify(webhook(commentCreate)));

      const wrong = yield* Effect.flip(
        linear.verify(signed(commentCreate, "other"))
      );

      const noTimestamp = yield* Effect.flip(
        linear.verify(signed({ data: {} }))
      );

      expect(missing).toMatchObject({ reason: "missing" });
      expect(wrong).toMatchObject({ reason: "mismatch" });
      expect(noTimestamp).toMatchObject({ reason: "malformed" });
    })
);

it.effect(
  "rejects a correctly signed webhook outside the freshness window",
  () =>
    Effect.gen(function* check() {
      yield* TestClock.setTime(hookTime + 61_000);
      const stale = yield* Effect.flip(linear.verify(signed(commentCreate)));
      expect(stale).toMatchObject({
        provider: "linear",
      });
      yield* TestClock.setTime(hookTime + 59_000);
      yield* linear.verify(signed(commentCreate));
    })
);

it.effect(
  "treats an issue as a thread root with its title and description",
  () =>
    Effect.gen(function* check() {
      const [event] = eventsOf(yield* linear.parse(webhook(issueCreate)));
      expect(event).toMatchObject({
        author: { id: "u-ada" },
        channel: "team-eng",
        kind: "message",
        messageId: "iss-1",
        text: "Login fails\n\nSteps to reproduce",
      });
      expect(event?.thread).toBeUndefined();
    })
);

it.effect("maps comments to replies in the issue thread, with parents", () =>
  Effect.gen(function* check() {
    const [created] = eventsOf(yield* linear.parse(webhook(commentCreate)));
    const [nested] = eventsOf(yield* linear.parse(webhook(commentReply)));
    expect(created).toMatchObject({
      channel: "team-eng",
      kind: "message",
      messageId: "c-1",
      thread: "iss-1",
      text: "Looks like a **race**",
    });
    expect(created?.replyToExternal?.message).toBe("iss-1");
    expect(nested?.replyToExternal?.message).toBe("c-1");
    expect(nested?.author.name).toBe("Bob");
  })
);

it.effect("maps comment update and remove to edit and delete", () =>
  Effect.gen(function* check() {
    const [edit] = eventsOf(yield* linear.parse(webhook(commentUpdate)));
    const [removal] = eventsOf(yield* linear.parse(webhook(commentRemove)));
    expect(edit).toMatchObject({
      kind: "edit",
      messageId: "c-1",
      thread: "iss-1",
    });
    expect(removal).toMatchObject({ kind: "delete", messageId: "c-1" });
  })
);

it.effect("ignores comments from our own app user and unsupported types", () =>
  Effect.gen(function* check() {
    expect(eventsOf(yield* linear.parse(webhook(ownComment)))).toHaveLength(0);
    const failure = yield* Effect.flip(linear.parse(webhook(projectUpdate)));
    expect(failure._tag).toBe("UnsupportedEvent");
  })
);

const target = new ExternalRef({
  channel: "team-eng",
  key: "linear",
  provider: "linear",
  thread: "iss-1",
});

const created = {
  data: { commentCreate: { comment: { id: "c-99" }, success: true } },
};

it.effect(
  "creates a comment through GraphQL commentCreate with issueId and parentId",
  () =>
    Effect.gen(function* check() {
      const platform = fakePlatform(() => ({ body: created, status: 200 }));

      const ref = yield* linear
        .deliver(
          new OutboundMessage({
            author: "claude via ada",
            replyTo: new ExternalRef({
              channel: "team-eng",
              key: "linear",
              message: "c-1",
              provider: "linear",
              thread: "iss-1",
            }),
            target,
            text: "on it",
          })
        )
        .pipe(Effect.provide(platform.layer));

      const [request] = platform.requests;
      expect(request?.method).toBe("POST");
      expect(request?.url).toBe(linearEndpoint);
      expect(request?.headers.authorization).toBe(apiKey);
      expect(request?.body).toMatchObject({
        variables: {
          input: {
            body: "**claude via ada**\n\non it",
            issueId: "iss-1",
            parentId: "c-1",
          },
        },
      });
      expect(JSON.stringify(request?.body)).toContain("commentCreate");
      expect(ref).toMatchObject({
        message: "c-99",
        provider: "linear",
        thread: "iss-1",
      });
    })
);

it.effect("omits parentId when replying to the issue itself", () =>
  Effect.gen(function* check() {
    const platform = fakePlatform(() => ({ body: created, status: 200 }));
    yield* linear
      .deliver(new OutboundMessage({ author: "a", target, text: "x" }))
      .pipe(Effect.provide(platform.layer));
    expect(JSON.stringify(platform.requests[0]?.body)).not.toContain(
      "parentId"
    );
  })
);

it.effect(
  "fails with the GraphQL error text, and without an issue thread",
  () =>
    Effect.gen(function* check() {
      const platform = fakePlatform(() => ({
        body: { errors: [{ message: "Entity not found: Issue" }] },
        status: 200,
      }));

      const failure = yield* Effect.flip(
        linear
          .deliver(new OutboundMessage({ author: "a", target, text: "x" }))
          .pipe(Effect.provide(platform.layer))
      );

      expect(failure).toMatchObject({
        platformError: "Entity not found: Issue",
      });

      const noThread = yield* Effect.flip(
        linear
          .deliver(
            new OutboundMessage({
              author: "a",
              target: new ExternalRef({
                channel: "team-eng",
                key: "linear",
                provider: "linear",
              }),
              text: "x",
            })
          )
          .pipe(Effect.provide(platform.layer))
      );

      expect(noThread._tag).toBe("DeliveryFailed");
      expect(platform.requests).toHaveLength(1);
    })
);
