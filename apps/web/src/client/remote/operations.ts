import type { BoardError } from "@mighty-board/board";
import { boardContracts } from "@mighty-board/board/contracts";
import { toRpcGroup } from "@mighty-board/capability/rpc-group";
import { Context, Effect, Layer, Predicate } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { RpcClient, RpcSerialization } from "effect/rpc";
import type { RpcClientError } from "effect/rpc";

import { BoardClientError } from "../board-client.ts";
import type { BoardOperations } from "../board-client.ts";
import { trackClaims } from "../claims.ts";

export class RemoteOperations extends Context.Service<
  RemoteOperations,
  BoardOperations
>()("@mighty-board/web/RemoteOperations") {}

const toClientError = (
  error: BoardError | RpcClientError.RpcClientError
): BoardClientError =>
  Predicate.isTagged(error, "RpcClientError")
    ? new BoardClientError({
        code: "transport",
        message: `Calling the board server failed: ${error.message}. Fix: check that you are signed in at \`/sign-in\` and that the board server is running.`,
      })
    : new BoardClientError({ code: error._tag, message: error.message });

const call = <A>(
  effect: Effect.Effect<A, BoardError | RpcClientError.RpcClientError>
) => effect.pipe(Effect.mapError(toClientError));

const makeRemoteOperations = Effect.gen(function* makeOperations() {
  const rpc = yield* RpcClient.make(toRpcGroup(boardContracts).group);
  const claims = yield* trackClaims;

  const operations: BoardOperations = {
    channelCreate: (input) =>
      call(rpc.channel_create(input)).pipe(
        Effect.map((result) => result.channel)
      ),
    channelList: call(rpc.channel_list({})),
    edit: (input) => call(rpc.message_edit(input)),
    label: (input) => call(rpc.message_label(input)),
    messages: (input) => call(rpc.message_list(input)),
    post: (input) => call(rpc.message_post(input)),
    presenceList: call(rpc.presence_list({ within: 900 })),
    react: (input) => call(rpc.message_react(input)),
    remove: (input) => call(rpc.message_delete(input)),
    reply: (input) => call(rpc.message_reply(input)),
    taskAssign: (input) => call(rpc.task_assign(input)),
    taskBlock: (input) =>
      claims.peek(input.id).pipe(
        Effect.flatMap((claim) =>
          call(rpc.task_block({ claim, id: input.id, reason: input.reason }))
        ),
        Effect.flatMap(claims.settle(input.id))
      ),
    taskCancel: (input) =>
      call(rpc.task_cancel(input)).pipe(
        Effect.flatMap(claims.settle(input.id))
      ),
    taskClaim: (input) =>
      call(rpc.task_claim(input)).pipe(
        Effect.flatMap((claimed) =>
          claimed === null
            ? Effect.fail(
                new BoardClientError({
                  code: "NothingReady",
                  message: `Task "${input.id}" was not ready to claim. Fix: refresh the task and try again.`,
                })
              )
            : Effect.as(claims.remember(input.id, claimed.claim), claimed.item)
        )
      ),
    taskComplete: (input) =>
      claims.require(input.id).pipe(
        Effect.flatMap((handle) =>
          call(
            rpc.task_complete({ ...handle, id: input.id, result: input.result })
          )
        ),
        Effect.flatMap(claims.settle(input.id))
      ),
    taskCreate: (input) =>
      call(rpc.task_create(input)).pipe(
        Effect.tap((created) =>
          created.claim === null
            ? Effect.void
            : claims.remember(created.item.message.id, created.claim)
        ),
        Effect.map((created) => created.item)
      ),
    taskFail: (input) =>
      claims.require(input.id).pipe(
        Effect.flatMap((handle) =>
          call(rpc.task_fail({ ...handle, id: input.id, reason: input.reason }))
        ),
        Effect.flatMap(claims.settle(input.id))
      ),
    taskList: (input) => call(rpc.task_list(input)),
    taskRelease: (input) =>
      claims.require(input.id).pipe(
        Effect.flatMap((handle) =>
          call(rpc.task_release({ ...handle, id: input.id }))
        ),
        Effect.flatMap(claims.settle(input.id))
      ),
    taskRenew: (input) =>
      claims.require(input.id).pipe(
        Effect.flatMap((handle) =>
          call(rpc.task_renew({ ...handle, id: input.id }))
        ),
        Effect.tap((renewed) => claims.remember(input.id, renewed)),
        Effect.map((renewed) => renewed.item)
      ),
    taskReopen: (input) => call(rpc.task_reopen(input)),
    taskUnblock: (input) => call(rpc.task_unblock(input)),
    thread: (input) => call(rpc.message_get(input)),
    threads: (input) => call(rpc.thread_list(input)),
  };

  return operations;
});

export const rpcOperations = Layer.effect(
  RemoteOperations,
  makeRemoteOperations
).pipe(
  Layer.provide(
    RpcClient.layerProtocolHttp({
      transformClient: HttpClient.mapRequest(HttpClientRequest.setUrl("/rpc")),
      url: "",
    })
  ),
  Layer.provide([RpcSerialization.layerNdjson, FetchHttpClient.layer])
);
