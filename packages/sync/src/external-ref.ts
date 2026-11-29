import { Effect, Option, Schema } from "effect";

import { InvalidExternalRef } from "./invalid-external-ref.ts";
import {
  ProviderKey,
  ProviderNameSchema,
  providerOfKey,
} from "./provider-name.ts";

const segment = Schema.NonEmptyString;

export class ExternalRef extends Schema.Class<
  ExternalRef,
  { readonly brand: unique symbol }
>("ExternalRef")({
  channel: segment,
  key: ProviderKey,
  message: Schema.optional(segment),
  provider: ProviderNameSchema,
  thread: Schema.optional(segment),
}) {}

export interface RefParts {
  readonly key: string;
  readonly channel: string;
  readonly thread?: string | undefined;
  readonly message?: string | undefined;
}

const encodeSegment = (value: string) =>
  value.replaceAll("%", "%25").replaceAll(":", "%3A");

const decodeSegment = (value: string | undefined) =>
  value === undefined || value === ""
    ? undefined
    : value.replaceAll("%3A", ":").replaceAll("%25", "%");

export const formatExternalRef = (ref: RefParts): string => {
  const parts = [ref.key, encodeSegment(ref.channel)];

  if (ref.thread !== undefined) {
    parts.push(encodeSegment(ref.thread));
  } else if (ref.message !== undefined) {
    parts.push("");
  }

  if (ref.message !== undefined) {
    parts.push(encodeSegment(ref.message));
  }

  return parts.join(":");
};

export const parseExternalRef = (
  value: string
): Effect.Effect<ExternalRef, InvalidExternalRef> => {
  const [key = "", channel = "", thread, message, ...rest] = value.split(":");
  const orphanMessage = thread === "" && message === undefined;
  const wellFormed = channel !== "" && rest.length === 0 && !orphanMessage;
  const invalid = new InvalidExternalRef({ value });

  return Option.match(providerOfKey(key), {
    onNone: () => Effect.fail(invalid),
    onSome: (provider) =>
      wellFormed
        ? Effect.succeed(
            new ExternalRef({
              channel: decodeSegment(channel) ?? channel,
              key,
              message: decodeSegment(message),
              provider,
              thread: decodeSegment(thread),
            })
          )
        : Effect.fail(invalid),
  });
};
