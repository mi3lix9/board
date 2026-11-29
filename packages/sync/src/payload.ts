import { Config, Effect, Option, Schema } from "effect";

import { MalformedPayload } from "./malformed-payload.ts";
import type { ProviderName } from "./provider-name.ts";
import { ProviderNotConfigured } from "./provider-not-configured.ts";

export const decodePayload = <S extends Schema.Decoder<unknown>>(
  provider: ProviderName,
  schema: S,
  rawBody: string
): Effect.Effect<S["Type"], MalformedPayload, S["DecodingServices"]> =>
  Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))(rawBody).pipe(
    Effect.mapError(
      (cause) =>
        new MalformedPayload({ cause, detail: "body is not JSON", provider })
    ),
    Effect.flatMap((json) =>
      Schema.decodeUnknownEffect(schema)(json).pipe(
        Effect.mapError(
          (cause) =>
            new MalformedPayload({
              cause,
              detail: "fields do not match the documented shape",
              provider,
            })
        )
      )
    )
  );

export const requiredSecret = (provider: ProviderName, variable: string) =>
  Config.Redacted(variable).pipe(
    Effect.mapError(
      (cause) => new ProviderNotConfigured({ cause, provider, variable })
    )
  );

export const optionalValue = (variable: string) =>
  Config.option(Config.String(variable)).pipe(
    Effect.map(Option.getOrUndefined)
  );

export const providerKey = (provider: ProviderName, variable: string) =>
  Config.String(variable).pipe(
    Config.withDefault(provider),
    Effect.mapError(
      (cause) => new ProviderNotConfigured({ cause, provider, variable })
    )
  );
