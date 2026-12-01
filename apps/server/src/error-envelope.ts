import { Effect, Option, Schema } from "effect";

const WireError = Schema.fromJsonString(
  Schema.Struct({
    _tag: Schema.String,
    message: Schema.optional(Schema.String),
  })
);

const AlreadyEnveloped = Schema.fromJsonString(
  Schema.Struct({
    error: Schema.Struct({ code: Schema.String, message: Schema.String }),
  })
);

const STATUS_CODES = new Map([
  [400, "invalid_request"],
  [401, "unauthenticated"],
  [403, "forbidden"],
  [404, "not_found"],
  [405, "method_not_allowed"],
  [409, "conflict"],
  [415, "unsupported_media_type"],
  [422, "invalid_request"],
]);

export const errorResponse = (
  status: number,
  code: string,
  message: string,
  headers: Readonly<Record<string, string>> = {}
) => Response.json({ error: { code, message } }, { headers, status });

export const envelope = (response: Response): Effect.Effect<Response> => {
  if (response.status < 400) {
    return Effect.succeed(response);
  }

  const { status } = response;

  return Effect.promise(() => response.text()).pipe(
    Effect.map((text) => {
      if (Option.isSome(Schema.decodeOption(AlreadyEnveloped)(text))) {
        return new Response(text, {
          headers: { "content-type": "application/json" },
          status,
        });
      }

      return Option.match(Schema.decodeOption(WireError)(text), {
        onNone: () =>
          errorResponse(
            status,
            STATUS_CODES.get(status) ?? "error",
            text === ""
              ? `The request failed with status ${String(status)}.`
              : text
          ),
        onSome: (wire) =>
          errorResponse(status, wire._tag, wire.message ?? wire._tag),
      });
    })
  );
};
