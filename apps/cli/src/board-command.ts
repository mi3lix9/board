import { BoardFailure, boardContracts } from "@mighty-board/board/contracts";
import { implement, toCommand } from "@mighty-board/capability";
import type { AnyContract, Capability } from "@mighty-board/capability";
import { make } from "@mighty-board/client";
import type { ClientError } from "@mighty-board/client";
import {
  Config,
  Context,
  Effect,
  Layer,
  Option,
  Predicate,
  Redacted,
  Schema,
} from "effect";
import { Command } from "effect/cli";
import { FetchHttpClient } from "effect/http";

const connect = Effect.gen(function* connectRemoteBoard() {
  const url = yield* Config.String("MIGHTY_BOARD_URL").pipe(
    Config.withDefault("http://127.0.0.1:4100")
  );

  const token = yield* Config.Redacted("MIGHTY_BOARD_TOKEN");
  const as = yield* Config.option(Config.String("MIGHTY_BOARD_AS"));

  return yield* make({
    as: Option.getOrUndefined(as),
    token: Redacted.value(token),
    url,
  });
}).pipe(Effect.provide(FetchHttpClient.layer));

export class RemoteBoard extends Context.Service<
  RemoteBoard,
  { readonly client: typeof connect }
>()("@mighty-board/cli/RemoteBoard") {
  static readonly layer = Layer.succeed(
    RemoteBoard,
    RemoteBoard.of({ client: connect })
  );
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- the board contract decodes the command input before this runs.
type Invoke = (input: unknown) => Effect.Effect<unknown, ClientError>;

const asBoardFailure = (error: ClientError | Config.ConfigError) =>
  Predicate.isTagged(error, "BoardApiError")
    ? Schema.decodeUnknownEffect(BoardFailure)({
        _tag: error.code,
        message: error.message,
      }).pipe(
        Effect.matchEffect({
          onFailure: () => Effect.die(error),
          onSuccess: (failure) => Effect.fail(failure),
        })
      )
    : Effect.die(error);

type BoardContract = (typeof boardContracts)[number];

const remote = (contract: AnyContract) => {
  const capability = implement(contract, (input) =>
    RemoteBoard.use(({ client }) => client).pipe(
      Effect.flatMap((board) => {
        // SAFETY: `BoardClient` has one operation per board contract name, each taking that contract's input.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- the client's per-name mapped type is erased to a name-indexed lookup here.
        const run = (board as unknown as Readonly<Record<string, Invoke>>)[
          contract.name
        ];

        return run === undefined
          ? Effect.die(new Error(`No client operation named ${contract.name}`))
          : run(input);
      }),
      Effect.matchEffect({
        onFailure: asBoardFailure,
        onSuccess: (output) => Effect.succeed(output),
      })
    )
  );

  // SAFETY: the handler above takes its input from `contract` and fails only with `BoardFailure` members or defects, which is the channel set of a capability for any board contract; it needs only `RemoteBoard`.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- the erased capability is restored to the board contracts' precise type.
  return capability as unknown as Capability<BoardContract, RemoteBoard>;
};

export const remoteCapabilities = boardContracts.map(remote);

export const boardCommand = Command.make("board").pipe(
  Command.withDescription(
    "Work with a running board over its API (MIGHTY_BOARD_URL, MIGHTY_BOARD_TOKEN, MIGHTY_BOARD_AS)"
  ),
  Command.withSubcommands(
    remoteCapabilities.map((capability) => toCommand(capability))
  )
);
