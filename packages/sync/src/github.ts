import { Context, Effect, Layer, Redacted, Schema } from "effect";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import { Author } from "./author.ts";
import { constantTimeEqual, headerValue, hmacHex } from "./crypto.ts";
import { DeliveryFailed } from "./delivery-failed.ts";
import { ExternalRef } from "./external-ref.ts";
import { decodeReply, excerpt, send } from "./http.ts";
import { InboundEvent } from "./inbound-event.ts";
import type { EventKind } from "./inbound-event.ts";
import { attributed } from "./outbound-message.ts";
import type { OutboundMessage } from "./outbound-message.ts";
import {
  decodePayload,
  optionalValue,
  providerKey,
  requiredSecret,
} from "./payload.ts";
import type { Provider, WebhookRequest } from "./provider.ts";
import { SignatureInvalid } from "./signature-invalid.ts";
import { UnsupportedEvent } from "./unsupported-event.ts";

export interface GitHubConfig {
  readonly key: string;
  readonly webhookSecret: Redacted.Redacted;
  readonly token: Redacted.Redacted;
  readonly botLogin?: string | undefined;
  readonly apiBase?: string | undefined;
}

export const githubApiBase = "https://api.github.com";

export const githubApiVersion = "2022-11-28";

const GitHubUser = Schema.Struct({
  login: Schema.String,
  type: Schema.optional(Schema.String),
});

const Comment = Schema.Struct({
  body: Schema.optional(Schema.NullOr(Schema.String)),
  created_at: Schema.optional(Schema.String),
  id: Schema.Finite,
  in_reply_to_id: Schema.optional(Schema.Finite),
  updated_at: Schema.optional(Schema.String),
  user: Schema.optional(Schema.NullOr(GitHubUser)),
});

const Thread = Schema.Struct({
  body: Schema.optional(Schema.NullOr(Schema.String)),
  created_at: Schema.optional(Schema.String),
  number: Schema.Finite,
  title: Schema.optional(Schema.String),
  user: Schema.optional(Schema.NullOr(GitHubUser)),
});

const GitHubHook = Schema.Struct({
  action: Schema.String,
  comment: Schema.optional(Comment),
  issue: Schema.optional(Thread),
  pull_request: Schema.optional(Thread),
  repository: Schema.Struct({ full_name: Schema.String }),
  sender: Schema.optional(GitHubUser),
});

type Hook = typeof GitHubHook.Type;

type ThreadType = typeof Thread.Type;

const CreatedComment = Schema.Struct({ id: Schema.Finite });

const commentKinds: ReadonlyMap<string, EventKind> = new Map([
  ["created", "message"],
  ["edited", "edit"],
  ["deleted", "delete"],
]);

const instant = (value: string | undefined) => {
  const parsed = value === undefined ? Number.NaN : Date.parse(value);

  return Number.isNaN(parsed) ? 0 : parsed;
};

const authorOf = (
  hook: Hook,
  user: typeof GitHubUser.Type | null | undefined
) => {
  const login = user?.login ?? hook.sender?.login ?? "unknown";

  return new Author({
    id: login,
    isBot: (user?.type ?? hook.sender?.type) === "Bot",
    name: login,
  });
};

const rootText = (root: ThreadType) =>
  [root.title, root.body]
    .filter((part) => part !== undefined && part !== null && part !== "")
    .join("\n\n");

export const makeGitHub = (config: GitHubConfig): Provider => {
  const { key } = config;
  const apiBase = config.apiBase ?? githubApiBase;

  const isSelf = (login: string) =>
    config.botLogin !== undefined && login === config.botLogin;

  const verify = Effect.fn("GitHub.verify")(function* verify(
    request: WebhookRequest
  ) {
    const signature = headerValue(request.headers, "x-hub-signature-256");

    if (signature === undefined) {
      return yield* new SignatureInvalid({
        provider: "github",
        reason: "missing",
      });
    }

    if (!signature.startsWith("sha256=")) {
      return yield* new SignatureInvalid({
        provider: "github",
        reason: "malformed",
      });
    }

    const expected = `sha256=${yield* hmacHex(
      Redacted.value(config.webhookSecret),
      request.rawBody
    )}`;

    return yield* constantTimeEqual(expected, signature)
      ? Effect.void
      : Effect.fail(
          new SignatureInvalid({ provider: "github", reason: "mismatch" })
        );
  });

  const rootEvents = (
    hook: Hook,
    root: ThreadType,
    delivery: string | undefined
  ): readonly InboundEvent[] => {
    const author = authorOf(hook, root.user);
    const channel = hook.repository.full_name;

    return isSelf(author.id)
      ? []
      : [
          new InboundEvent({
            author,
            channel,
            dedupeId: delivery ?? `root:${channel}:${root.number}`,
            key,
            kind: "message",
            messageId: String(root.number),
            occurredAt: instant(root.created_at),
            provider: "github",
            text: rootText(root),
          }),
        ];
  };

  const commentEvents = (
    hook: Hook,
    root: ThreadType,
    comment: typeof Comment.Type,
    delivery: string | undefined
  ): readonly InboundEvent[] | undefined => {
    const kind = commentKinds.get(hook.action);
    const author = authorOf(hook, comment.user);
    const channel = hook.repository.full_name;
    const thread = String(root.number);

    if (kind === undefined) {
      return undefined;
    }

    return isSelf(author.id)
      ? []
      : [
          new InboundEvent({
            author,
            channel,
            dedupeId: delivery ?? `comment:${comment.id}:${hook.action}`,
            key,
            kind,
            messageId: String(comment.id),
            occurredAt: instant(
              kind === "message" ? comment.created_at : comment.updated_at
            ),
            provider: "github",
            replyToExternal: new ExternalRef({
              channel,
              key,
              message: String(comment.in_reply_to_id ?? thread),
              provider: "github",
              thread,
            }),
            text: comment.body ?? "",
            thread,
          }),
        ];
  };

  const eventsOf = (
    name: string,
    hook: Hook,
    delivery: string | undefined
  ): readonly InboundEvent[] | undefined => {
    const opened = hook.action === "opened";

    if (name === "issues" && opened && hook.issue !== undefined) {
      return rootEvents(hook, hook.issue, delivery);
    }

    if (name === "pull_request" && opened && hook.pull_request !== undefined) {
      return rootEvents(hook, hook.pull_request, delivery);
    }

    const root = name === "issue_comment" ? hook.issue : undefined;

    const reviewRoot =
      name === "pull_request_review_comment" ? hook.pull_request : undefined;

    const thread = root ?? reviewRoot;

    return thread === undefined || hook.comment === undefined
      ? undefined
      : commentEvents(hook, thread, hook.comment, delivery);
  };

  const parse = Effect.fn("GitHub.parse")(function* parse(
    request: WebhookRequest
  ) {
    const name = headerValue(request.headers, "x-github-event") ?? "unknown";
    const delivery = headerValue(request.headers, "x-github-delivery");
    const hook = yield* decodePayload("github", GitHubHook, request.rawBody);

    return (
      eventsOf(name, hook, delivery) ??
      (yield* new UnsupportedEvent({
        detail: `${name} ${hook.action}`,
        provider: "github",
      }))
    );
  });

  const deliver = Effect.fn("GitHub.deliver")(function* deliver(
    message: OutboundMessage
  ) {
    const { thread } = message.target;
    const [owner, repo, ...extra] = message.target.channel.split("/");

    if (
      thread === undefined ||
      owner === undefined ||
      repo === undefined ||
      extra.length > 0
    ) {
      return yield* new DeliveryFailed({
        platformError:
          "a GitHub comment needs an `owner/repo` channel and an issue or PR number as thread",
        provider: "github",
        status: 0,
      });
    }

    const token = Redacted.value(config.token);

    const request = HttpClientRequest.post(
      `${apiBase}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${encodeURIComponent(thread)}/comments`
    ).pipe(
      HttpClientRequest.bearerToken(token),
      HttpClientRequest.setHeaders({
        accept: "application/vnd.github+json",
        "user-agent": "mighty-board",
        "x-github-api-version": githubApiVersion,
      }),
      HttpClientRequest.bodyJsonUnsafe({ body: attributed(message) })
    );

    const response = yield* send("github", request, [token]);

    if (response.status >= 300) {
      return yield* new DeliveryFailed({
        platformError: excerpt(response.text),
        provider: "github",
        status: response.status,
      });
    }

    const created = yield* decodeReply("github", CreatedComment, response);

    return new ExternalRef({
      channel: message.target.channel,
      key,
      message: String(created.id),
      provider: "github",
      thread,
    });
  });

  return {
    deliver,
    formatOutbound: (markdown) => markdown,
    key,
    name: "github",
    parse,
    verify,
  };
};

export const githubConfig = Effect.gen(function* githubConfig() {
  return {
    botLogin: yield* optionalValue("GITHUB_BOT_LOGIN"),
    key: yield* providerKey("github", "GITHUB_KEY"),
    token: yield* requiredSecret("github", "GITHUB_TOKEN"),
    webhookSecret: yield* requiredSecret("github", "GITHUB_WEBHOOK_SECRET"),
  } satisfies GitHubConfig;
});

export class GitHub extends Context.Service<GitHub, Provider>()(
  "@mighty-board/sync/GitHub"
) {
  static readonly layer = (config: GitHubConfig) =>
    Layer.succeed(this, makeGitHub(config));

  static readonly layerConfig = Layer.effect(
    this,
    githubConfig.pipe(Effect.map((config) => makeGitHub(config)))
  );
}
