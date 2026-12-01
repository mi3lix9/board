import { Board, BoardLog, displayActor } from "@mighty-board/board";
import type { Actor, BoardError } from "@mighty-board/board";
import { Effect, Layer } from "effect";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";

import { BoardClient, BoardClientError, notInDemo } from "../board-client.ts";
import type { BoardClientService } from "../board-client.ts";
import { trackClaims } from "../claims.ts";
import { ada } from "./cast.ts";
import { seedBoard } from "./seed.ts";
import { runSimulator } from "./simulator.ts";

export const demoMe: Actor = ada;

const toClientError = (error: BoardError) =>
  new BoardClientError({ code: error._tag, message: error.message });

const call = <A, R>(effect: Effect.Effect<A, BoardError, R>) =>
  effect.pipe(Effect.mapError(toClientError));

export const engineLayer = Board.layer().pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      BoardLog.memory,
      SecureRandom.layerWebCrypto,
      Digest.layerWebCrypto
    )
  )
);

export const makeDemoClient = Effect.gen(function* makeDemoClient() {
  const board = yield* Board;
  const log = yield* BoardLog;
  const claims = yield* trackClaims;

  const touched = <A, E>(effect: Effect.Effect<A, E>) =>
    Effect.tap(effect, () => board.seen(demoMe, "ui"));

  const client: BoardClientService = {
    channelCreate: (input) =>
      touched(
        call(board.channelCreate(demoMe, input)).pipe(
          Effect.map((result) => result.channel)
        )
      ),
    channelList: call(board.channelList(demoMe)),
    edit: (input) => touched(call(board.edit(demoMe, input))),
    events: (after) => {
      const from = /^\d+$/u.test(after) ? BigInt(after) : 0n;

      return log.subscribe(from);
    },
    label: (input) => touched(call(board.label(demoMe, input))),
    me: board
      .me(demoMe)
      .pipe(Effect.map((me) => ({ actor: me.actor, display: me.display }))),
    messages: (input) => call(board.messages(demoMe, input)),
    mode: "demo",
    platformSignIn: () => Effect.fail(notInDemo("Signing in with a platform")),
    platforms: Effect.succeed([]),
    post: (input) => touched(call(board.post(demoMe, input))),
    presenceList: board.presenceList(demoMe, 900),
    react: (input) => touched(call(board.react(demoMe, input))),
    remove: (input) => touched(call(board.remove(demoMe, input))),
    reply: (input) => touched(call(board.reply(demoMe, input))),
    signIn: () =>
      Effect.succeed({ actor: demoMe, display: displayActor(demoMe) }),
    signUp: () => Effect.fail(notInDemo("Creating an account")),
    taskAssign: (input) => touched(call(board.taskAssign(demoMe, input))),
    taskBlock: (input) =>
      claims.peek(input.id).pipe(
        Effect.flatMap((claim) =>
          call(
            board.taskBlock(demoMe, {
              claim,
              id: input.id,
              reason: input.reason,
            })
          )
        ),
        Effect.flatMap(claims.settle(input.id)),
        touched
      ),
    taskCancel: (input) =>
      touched(
        call(board.taskCancel(demoMe, input)).pipe(
          Effect.flatMap(claims.settle(input.id))
        )
      ),
    taskClaim: (input) =>
      touched(
        call(board.taskClaim(demoMe, input)).pipe(
          Effect.tap((claimed) => claims.remember(input.id, claimed.claim)),
          Effect.map((claimed) => claimed.item)
        )
      ),
    taskComplete: (input) =>
      claims.require(input.id).pipe(
        Effect.flatMap((handle) =>
          call(
            board.taskComplete(demoMe, {
              ...handle,
              id: input.id,
              result: input.result,
            })
          )
        ),
        Effect.flatMap(claims.settle(input.id)),
        touched
      ),
    taskCreate: (input) =>
      touched(
        call(board.taskCreate(demoMe, input)).pipe(
          Effect.map((created) => created.item)
        )
      ),
    taskFail: (input) =>
      claims.require(input.id).pipe(
        Effect.flatMap((handle) =>
          call(
            board.taskFail(demoMe, {
              ...handle,
              id: input.id,
              reason: input.reason,
            })
          )
        ),
        Effect.flatMap(claims.settle(input.id)),
        touched
      ),
    taskList: (input) => call(board.taskList(demoMe, input)),
    taskRelease: (input) =>
      claims.require(input.id).pipe(
        Effect.flatMap((handle) =>
          call(board.taskRelease(demoMe, { ...handle, id: input.id }))
        ),
        Effect.flatMap(claims.settle(input.id)),
        touched
      ),
    taskRenew: (input) =>
      claims.require(input.id).pipe(
        Effect.flatMap((handle) =>
          call(board.taskRenew(demoMe, { ...handle, id: input.id }))
        ),
        Effect.tap((renewed) => claims.remember(input.id, renewed)),
        Effect.map((renewed) => renewed.item),
        touched
      ),
    taskReopen: (input) => touched(call(board.taskReopen(demoMe, input))),
    taskUnblock: (input) => touched(call(board.taskUnblock(demoMe, input))),
    thread: (input) => call(board.thread(demoMe, input)),
    threads: (input) => call(board.threads(demoMe, input)),
    tokenCreate: () => Effect.fail(notInDemo("Creating an API token")),
    tokenList: Effect.succeed([]),
    tokenRevoke: () => Effect.fail(notInDemo("Revoking an API token")),
  };

  return client;
});

export const demoClientLayer = (options: { readonly simulate: boolean }) =>
  Layer.effect(
    BoardClient,
    Effect.gen(function* buildDemo() {
      yield* seedBoard;

      if (options.simulate) {
        yield* Effect.forkScoped(runSimulator);
      }

      return yield* makeDemoClient;
    })
  ).pipe(Layer.provide(engineLayer));
