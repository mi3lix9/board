import { expect, it } from "@effect/vitest";
import { defineContract } from "@mighty-board/capability/define";
import { toRpcGroup } from "@mighty-board/capability/rpc-group";
import { PersonIdSchema } from "@mighty-board/database";
import { Context, Effect, Fiber, Layer, Queue, Schema } from "effect";
import type * as Headers from "effect/http/Headers";
import { RpcClient, RpcServer } from "effect/rpc";
import type { RpcGroup } from "effect/rpc";
import type * as RpcMessage from "effect/rpc/RpcMessage";

import {
  CurrentPerson,
  CurrentPersonMiddleware,
  CurrentPersonMiddlewareLayer,
  PrincipalResolver,
  Unauthenticated,
} from "../src/index.js";
import { signUp, testAuth } from "./harness.js";

const currentPersonContract = defineContract("currentPerson", {
  description: "Return the signed-in person's id.",
  failure: Schema.Never,
  input: Schema.Struct({}),
  output: PersonIdSchema,
});

const PersonRpcs = toRpcGroup([currentPersonContract]).group.middleware(
  CurrentPersonMiddleware
);

const personHandler = PersonRpcs.toLayerHandler("currentPerson", () =>
  Effect.map(Effect.context<CurrentPerson>(), (context) =>
    Context.get(context, CurrentPerson)
  )
);

const services = Layer.mergeAll(
  personHandler,
  CurrentPersonMiddlewareLayer
).pipe(Layer.provideMerge(testAuth()));

it.effect("protects an RPC call with the resolved person", () =>
  Effect.gen(function* protectsRpc() {
    const cookie = yield* signUp("rpc@example.com", "Rpc Person");
    const resolver = yield* PrincipalResolver;

    const principal = yield* resolver.resolve(
      new globalThis.Headers({ cookie })
    );

    const responses =
      yield* Queue.unbounded<
        RpcMessage.FromServer<RpcGroup.Rpcs<typeof PersonRpcs>>
      >();

    const server = yield* RpcServer.makeNoSerialization(PersonRpcs, {
      onFromServer: (message) =>
        Queue.offer(responses, message).pipe(Effect.asVoid),
    });

    const { client, write } = yield* RpcClient.makeNoSerialization<
      RpcGroup.Rpcs<typeof PersonRpcs>,
      Unauthenticated
    >(PersonRpcs, {
      onFromClient: ({ message }) => server.write(1, message),
    });

    const callCurrentPerson = (headers: Headers.Input = {}) =>
      Effect.gen(function* performCurrentPersonRequest() {
        const pending = yield* client
          .currentPerson({}, { headers })
          .pipe(Effect.forkChild);

        const response = yield* Queue.take(responses);

        yield* write(response);

        return yield* pending.pipe(Fiber.join);
      });

    const authenticatedPerson = yield* callCurrentPerson({ cookie });

    expect(`user:${authenticatedPerson}`).toBe(principal.id);

    const anonymousFailure = yield* Effect.flip(callCurrentPerson());

    expect(anonymousFailure).toBeInstanceOf(Unauthenticated);
  }).pipe(Effect.provide(services))
);
