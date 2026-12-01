import { expect, it } from "@effect/vitest";
import { Effect, Redacted, Schema } from "effect";

import { ExternalRef } from "../src/external-ref.ts";
import { githubApiVersion, makeGitHub } from "../src/github.ts";
import { OutboundMessage } from "../src/outbound-message.ts";
import issueCommentCreated from "./fixtures/github/issue_comment_created.json" with { type: "json" };
import issueCommentDeleted from "./fixtures/github/issue_comment_deleted.json" with { type: "json" };
import issueCommentEdited from "./fixtures/github/issue_comment_edited.json" with { type: "json" };
import issuesOpened from "./fixtures/github/issues_opened.json" with { type: "json" };
import ownBot from "./fixtures/github/own_bot_comment.json" with { type: "json" };
import pullRequestOpened from "./fixtures/github/pull_request_opened.json" with { type: "json" };
import push from "./fixtures/github/push.json" with { type: "json" };
import reviewComment from "./fixtures/github/review_comment_created.json" with { type: "json" };
import { eventsOf, fakePlatform, flipChar, hmac, webhook } from "./support.ts";
import type { Json } from "./support.ts";

const secret = "gh-secret";

const token = "ghp_very_secret";

const github = makeGitHub({
  botLogin: "mighty-board[bot]",
  key: "github",
  token: Redacted.make(token),
  webhookSecret: Redacted.make(secret),
});

const signed = (payload: Json, event: string, key = secret) => {
  const rawBody = JSON.stringify(payload);

  return {
    headers: {
      "x-github-delivery": "d-1",
      "x-github-event": event,
      "x-hub-signature-256": `sha256=${hmac(key, rawBody)}`,
    },
    rawBody,
  };
};

it.effect.prop(
  "a body signed with the secret verifies and any mutated byte fails",
  {
    body: Schema.NonEmptyString,
    index: Schema.Int,
    secret: Schema.NonEmptyString,
  },
  ({ body, index, secret: key }) =>
    Effect.gen(function* check() {
      const provider = makeGitHub({
        key: "github",
        token: Redacted.make(token),
        webhookSecret: Redacted.make(key),
      });

      const request = {
        headers: { "x-hub-signature-256": `sha256=${hmac(key, body)}` },
        rawBody: body,
      };

      yield* provider.verify(request);

      const failure = yield* Effect.flip(
        provider.verify({
          ...request,
          rawBody: flipChar(body, Math.abs(index)),
        })
      );

      expect(failure._tag).toBe("SignatureInvalid");
    }),
  { arbitrary: { runs: 60 } }
);

it.effect("rejects missing, unprefixed and wrong signatures", () =>
  Effect.gen(function* check() {
    const missing = yield* Effect.flip(github.verify(webhook("{}")));

    const unprefixed = yield* Effect.flip(
      github.verify(
        webhook("{}", { "x-hub-signature-256": hmac(secret, "{}") })
      )
    );

    const wrong = yield* Effect.flip(
      github.verify(signed({}, "ping", "other"))
    );

    expect(missing).toMatchObject({ reason: "missing" });
    expect(unprefixed).toMatchObject({ reason: "malformed" });
    expect(wrong).toMatchObject({ reason: "mismatch" });
    yield* github.verify(signed({}, "ping"));
  })
);

it.effect(
  "treats an opened issue and pull request as thread roots keyed by number",
  () =>
    Effect.gen(function* check() {
      const [issue] = eventsOf(
        yield* github.parse(signed(issuesOpened, "issues"))
      );

      const [pull] = eventsOf(
        yield* github.parse(signed(pullRequestOpened, "pull_request"))
      );

      expect(issue).toMatchObject({
        author: { id: "ada", isBot: false },
        channel: "acme/web",
        dedupeId: "d-1",
        kind: "message",
        messageId: "42",
        text: "Crash on save\n\nIt crashes.",
      });
      expect(issue?.thread).toBeUndefined();
      expect(pull).toMatchObject({
        messageId: "7",
        text: "Fix save\n\nCloses #42",
      });
    })
);

it.effect(
  "maps issue comments created, edited and deleted into the thread",
  () =>
    Effect.gen(function* check() {
      const [created] = eventsOf(
        yield* github.parse(signed(issueCommentCreated, "issue_comment"))
      );

      const [edited] = eventsOf(
        yield* github.parse(signed(issueCommentEdited, "issue_comment"))
      );

      const [deleted] = eventsOf(
        yield* github.parse(signed(issueCommentDeleted, "issue_comment"))
      );

      expect(created).toMatchObject({
        channel: "acme/web",
        kind: "message",
        messageId: "9001",
        text: "Reproduced",
        thread: "42",
      });
      expect(created?.replyToExternal).toMatchObject({
        message: "42",
        thread: "42",
      });
      expect(edited).toMatchObject({
        kind: "edit",
        text: "Reproduced on main",
      });
      expect(deleted).toMatchObject({ kind: "delete", messageId: "9001" });
    })
);

it.effect(
  "maps a pull request review comment, keeping its parent comment",
  () =>
    Effect.gen(function* check() {
      const [event] = eventsOf(
        yield* github.parse(
          signed(reviewComment, "pull_request_review_comment")
        )
      );

      expect(event).toMatchObject({ messageId: "9100", thread: "7" });
      expect(event?.replyToExternal?.message).toBe("9099");
    })
);

it.effect("ignores our own bot login and flags other bots", () =>
  Effect.gen(function* check() {
    expect(
      eventsOf(yield* github.parse(signed(ownBot, "issue_comment")))
    ).toHaveLength(0);

    const other = {
      ...ownBot,
      comment: {
        ...ownBot.comment,
        user: { login: "dependabot[bot]", type: "Bot" },
      },
    };

    const [event] = eventsOf(
      yield* github.parse(signed(other, "issue_comment"))
    );

    expect(event?.author.isBot).toBe(true);
  })
);

it.effect("reports unsupported events by name", () =>
  Effect.gen(function* check() {
    const failure = yield* Effect.flip(github.parse(signed(push, "push")));
    expect(failure._tag).toBe("UnsupportedEvent");
    const malformed = yield* Effect.flip(github.parse(webhook("[]")));
    expect(malformed._tag).toBe("MalformedPayload");
  })
);

const target = new ExternalRef({
  channel: "acme/web",
  key: "github",
  provider: "github",
  thread: "42",
});

it.effect(
  "posts an issue comment with bearer token, API version and GFM body",
  () =>
    Effect.gen(function* check() {
      const platform = fakePlatform(() => ({
        body: { id: 9500 },
        status: 201,
      }));

      const ref = yield* github
        .deliver(
          new OutboundMessage({
            author: "claude via ada",
            target,
            text: "- [x] done\n`code`",
          })
        )
        .pipe(Effect.provide(platform.layer));

      const [request] = platform.requests;
      expect(request?.method).toBe("POST");
      expect(request?.url).toBe(
        "https://api.github.com/repos/acme/web/issues/42/comments"
      );
      expect(request?.headers).toMatchObject({
        accept: "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "x-github-api-version": githubApiVersion,
      });
      expect(request?.body).toEqual({
        body: "**claude via ada**\n\n- [x] done\n`code`",
      });
      expect(ref).toMatchObject({
        channel: "acme/web",
        message: "9500",
        thread: "42",
      });
    })
);

it.effect(
  "fails on a platform error and when the channel is not owner/repo",
  () =>
    Effect.gen(function* check() {
      const platform = fakePlatform(() => ({
        body: { message: "Not Found" },
        status: 404,
      }));

      const failure = yield* Effect.flip(
        github
          .deliver(new OutboundMessage({ author: "a", target, text: "x" }))
          .pipe(Effect.provide(platform.layer))
      );

      expect(failure).toMatchObject({ status: 404 });
      expect(failure.platformError).toContain("Not Found");

      const bad = yield* Effect.flip(
        github
          .deliver(
            new OutboundMessage({
              author: "a",
              target: new ExternalRef({
                channel: "acme",
                key: "github",
                provider: "github",
                thread: "1",
              }),
              text: "x",
            })
          )
          .pipe(Effect.provide(platform.layer))
      );

      expect(bad._tag).toBe("DeliveryFailed");
      expect(platform.requests).toHaveLength(1);
    })
);
