import { Effect } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";

export const webHandler = (app: {
  readonly handle: (request: Request) => Effect.Effect<Response>;
}) =>
  Effect.gen(function* handleRequest() {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const web = yield* HttpServerRequest.toWeb(request);

    return HttpServerResponse.fromWeb(yield* app.handle(web));
  }).pipe(Effect.orDie);
