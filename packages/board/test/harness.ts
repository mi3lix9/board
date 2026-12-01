import { Effect, Layer } from "effect";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";

import { Board, BoardLog } from "../src/index.ts";
import type { Actor, BoardError, Policy } from "../src/index.ts";

export const ada: Actor = { principal: "ada" };

export const fixer: Actor = { principal: "ada", profile: "fixer" };

export const bob: Actor = { principal: "bob" };

export const profile = (name: string): Actor => ({
  principal: "ada",
  profile: name,
});

export const cryptoLayer = Layer.mergeAll(
  SecureRandom.layerWebCrypto,
  Digest.layerWebCrypto
);

export const boardLayer = (policy?: Policy) =>
  Board.layer({ policy }).pipe(
    Layer.provideMerge(Layer.mergeAll(BoardLog.memory, cryptoLayer))
  );

export const withBoard =
  (policy?: Policy) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(Effect.provide(boardLayer(policy)));

export const outcome = <A, R>(
  effect: Effect.Effect<A, BoardError, R>
): Effect.Effect<string, never, R> =>
  Effect.match(effect, {
    onFailure: (error) => error._tag,
    onSuccess: () => "ok",
  });

export type Attempt<A> =
  | { readonly code: string; readonly ok: false }
  | { readonly ok: true; readonly value: A };

export const attempt = <A, R>(
  effect: Effect.Effect<A, BoardError, R>
): Effect.Effect<Attempt<A>, never, R> =>
  Effect.match(effect, {
    onFailure: (error): Attempt<A> => ({ code: error._tag, ok: false }),
    onSuccess: (value): Attempt<A> => ({ ok: true, value }),
  });

export const restrictedPolicy: Policy = {
  grants: [
    {
      can: ["read", "post", "react", "label"],
      channels: ["*"],
      principals: ["bob"],
    },
  ],
  owners: ["ada"],
};
