import { Context, Effect, Layer, Redacted, Schema } from "effect";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import { Author } from "./author.ts";
import { constantTimeEqual, headerValue } from "./crypto.ts";
import { DeliveryFailed } from "./delivery-failed.ts";
import { ExternalRef } from "./external-ref.ts";
import { decodeReply, excerpt, send } from "./http.ts";
import { InboundEvent } from "./inbound-event.ts";
import { markdownToTelegramHtml } from "./markdown.ts";
import { attributed } from "./outbound-message.ts";
import type { OutboundMessage } from "./outbound-message.ts";
import { decodePayload, providerKey, requiredSecret } from "./payload.ts";
import type { Provider, WebhookRequest } from "./provider.ts";
import { SignatureInvalid } from "./signature-invalid.ts";
import { UnsupportedEvent } from "./unsupported-event.ts";

export interface TelegramConfig {
  readonly key: string;
  readonly botToken: Redacted.Redacted;
  readonly secretToken: Redacted.Redacted;
  readonly apiBase?: string | undefined;
}

export const telegramApiBase = "https://api.telegram.org";

export const telegramAllowedUpdates = [
  "message",
  "edited_message",
  "channel_post",
  "edited_channel_post",
] as const;

const TelegramUser = Schema.Struct({
  first_name: Schema.optional(Schema.String),
  id: Schema.Finite,
  is_bot: Schema.optional(Schema.Boolean),
  last_name: Schema.optional(Schema.String),
  username: Schema.optional(Schema.String),
});

const Chat = Schema.Struct({
  id: Schema.Finite,
  title: Schema.optional(Schema.String),
});

const ReplyTarget = Schema.Struct({
  message_id: Schema.Finite,
  message_thread_id: Schema.optional(Schema.Finite),
  reply_to_message: Schema.optional(
    Schema.Struct({ message_id: Schema.Finite })
  ),
});

const TelegramMessage = Schema.Struct({
  caption: Schema.optional(Schema.String),
  chat: Chat,
  date: Schema.Finite,
  from: Schema.optional(TelegramUser),
  message_id: Schema.Finite,
  message_thread_id: Schema.optional(Schema.Finite),
  reply_to_message: Schema.optional(ReplyTarget),
  sender_chat: Schema.optional(Chat),
  text: Schema.optional(Schema.String),
});

type MessageType = typeof TelegramMessage.Type;

const Update = Schema.Struct({
  channel_post: Schema.optional(TelegramMessage),
  edited_channel_post: Schema.optional(TelegramMessage),
  edited_message: Schema.optional(TelegramMessage),
  message: Schema.optional(TelegramMessage),
  update_id: Schema.Finite,
});

const SendReply = Schema.Struct({
  description: Schema.optional(Schema.String),
  error_code: Schema.optional(Schema.Finite),
  ok: Schema.Boolean,
  result: Schema.optional(Schema.Struct({ message_id: Schema.Finite })),
});

export const telegramChannel = (chatId: number, topic?: number) =>
  topic === undefined ? String(chatId) : `${chatId}/${topic}`;

const splitChannel = (channel: string) => {
  const [chat, topic, ...extra] = channel.split("/");

  return extra.length > 0 || chat === undefined || chat === ""
    ? undefined
    : { chat, topic };
};

const authorId = (message: MessageType) =>
  String(message.from?.id ?? message.sender_chat?.id ?? message.chat.id);

const authorName = (message: MessageType) => {
  const full = [message.from?.first_name, message.from?.last_name]
    .filter((part) => part !== undefined)
    .join(" ");

  return (
    message.from?.username ??
    (full === "" ? undefined : full) ??
    message.sender_chat?.title ??
    authorId(message)
  );
};

const threadRoot = (message: MessageType): string | undefined => {
  const reply = message.reply_to_message;

  if (reply === undefined || reply.message_id === message.message_thread_id) {
    return undefined;
  }

  return String(reply.reply_to_message?.message_id ?? reply.message_id);
};

const setupUrl = (apiBase: string, token: Redacted.Redacted, method: string) =>
  `${apiBase}/bot${Redacted.value(token)}/${method}`;

export const makeTelegram = (config: TelegramConfig): Provider => {
  const { key } = config;
  const apiBase = config.apiBase ?? telegramApiBase;
  const botId = Redacted.value(config.botToken).split(":")[0] ?? "";

  const verify = Effect.fn("Telegram.verify")(function* verify(
    request: WebhookRequest
  ) {
    const received = headerValue(
      request.headers,
      "x-telegram-bot-api-secret-token"
    );

    if (received === undefined) {
      return yield* new SignatureInvalid({
        provider: "telegram",
        reason: "missing",
      });
    }

    return yield* constantTimeEqual(
      Redacted.value(config.secretToken),
      received
    )
      ? Effect.void
      : Effect.fail(
          new SignatureInvalid({ provider: "telegram", reason: "mismatch" })
        );
  });

  const eventFor = (
    message: MessageType,
    updateId: number,
    edited: boolean
  ): InboundEvent => {
    const channel = telegramChannel(message.chat.id, message.message_thread_id);
    const thread = threadRoot(message);
    const reply = message.reply_to_message;

    return new InboundEvent({
      author: new Author({
        id: authorId(message),
        isBot: message.from?.is_bot === true,
        name: authorName(message),
      }),
      channel,
      dedupeId: `update:${updateId}`,
      key,
      kind: edited ? "edit" : "message",
      messageId: String(message.message_id),
      occurredAt: message.date * 1000,
      provider: "telegram",
      replyToExternal:
        thread === undefined || reply === undefined
          ? undefined
          : new ExternalRef({
              channel,
              key,
              message: String(reply.message_id),
              provider: "telegram",
              thread,
            }),
      text: message.text ?? message.caption ?? "",
      thread,
    });
  };

  const parse = Effect.fn("Telegram.parse")(function* parse(
    request: WebhookRequest
  ) {
    const update = yield* decodePayload("telegram", Update, request.rawBody);
    const edited = update.edited_message ?? update.edited_channel_post;
    const message = update.message ?? update.channel_post ?? edited;

    if (message === undefined) {
      return yield* new UnsupportedEvent({
        detail: "update without a message",
        provider: "telegram",
      });
    }

    return authorId(message) === botId
      ? []
      : [eventFor(message, update.update_id, edited !== undefined)];
  });

  const formatOutbound = markdownToTelegramHtml;

  const deliver = Effect.fn("Telegram.deliver")(function* deliver(
    message: OutboundMessage
  ) {
    const target = splitChannel(message.target.channel);

    if (target === undefined) {
      return yield* new DeliveryFailed({
        platformError:
          "a Telegram channel reads `<chat id>` or `<chat id>/<topic id>`",
        provider: "telegram",
        status: 0,
      });
    }

    const replyTo = message.replyTo?.message ?? message.target.thread;

    const request = HttpClientRequest.post(
      setupUrl(apiBase, config.botToken, "sendMessage")
    ).pipe(
      HttpClientRequest.bodyJsonUnsafe({
        chat_id: Number(target.chat),
        message_thread_id:
          target.topic === undefined ? undefined : Number(target.topic),
        parse_mode: "HTML",
        reply_parameters:
          replyTo === undefined ? undefined : { message_id: Number(replyTo) },
        text: formatOutbound(attributed(message)),
      })
    );

    const response = yield* send("telegram", request, [
      Redacted.value(config.botToken),
    ]);

    const reply = yield* decodeReply("telegram", SendReply, response);

    if (response.status >= 400 || !reply.ok || reply.result === undefined) {
      return yield* new DeliveryFailed({
        platformError: reply.description ?? excerpt(response.text),
        provider: "telegram",
        status: response.status,
      });
    }

    const id = String(reply.result.message_id);

    return new ExternalRef({
      channel: message.target.channel,
      key,
      message: id,
      provider: "telegram",
      thread: message.target.thread ?? id,
    });
  });

  return { deliver, formatOutbound, key, name: "telegram", parse, verify };
};

export interface SetWebhookInput {
  readonly botToken: Redacted.Redacted;
  readonly url: string;
  readonly secretToken: Redacted.Redacted;
  readonly apiBase?: string | undefined;
}

export const setWebhookRequest = (input: SetWebhookInput) =>
  HttpClientRequest.post(
    setupUrl(input.apiBase ?? telegramApiBase, input.botToken, "setWebhook")
  ).pipe(
    HttpClientRequest.bodyJsonUnsafe({
      allowed_updates: telegramAllowedUpdates,
      secret_token: Redacted.value(input.secretToken),
      url: input.url,
    })
  );

export const setWebhook = Effect.fnUntraced(function* setWebhook(
  input: SetWebhookInput
) {
  const response = yield* send("telegram", setWebhookRequest(input), [
    Redacted.value(input.botToken),
  ]);

  return yield* response.status >= 400
    ? Effect.fail(
        new DeliveryFailed({
          platformError: excerpt(response.text),
          provider: "telegram",
          status: response.status,
        })
      )
    : Effect.void;
});

export const telegramConfig = Effect.gen(function* telegramConfig() {
  return {
    botToken: yield* requiredSecret("telegram", "TELEGRAM_BOT_TOKEN"),
    key: yield* providerKey("telegram", "TELEGRAM_KEY"),
    secretToken: yield* requiredSecret("telegram", "TELEGRAM_WEBHOOK_SECRET"),
  } satisfies TelegramConfig;
});

export class Telegram extends Context.Service<Telegram, Provider>()(
  "@mighty-board/sync/Telegram"
) {
  static readonly layer = (config: TelegramConfig) =>
    Layer.succeed(this, makeTelegram(config));

  static readonly layerConfig = Layer.effect(
    this,
    telegramConfig.pipe(Effect.map((config) => makeTelegram(config)))
  );
}
