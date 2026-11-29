import type { BoardEvent } from "@mighty-board/board/schema";
import { Effect, Stream } from "effect";
import { FetchHttpClient } from "effect/http";

import { make } from "./client.ts";
import type {
  BoardClient,
  UploadedAttachment,
  ClientError,
  ClientOptions,
  EventsQuery,
} from "./client.ts";

type OperationName = Exclude<keyof BoardClient, "attachments" | "events">;

type Input<Name extends OperationName> = Parameters<BoardClient[Name]>[0];

type Output<Name extends OperationName> = Effect.Success<
  ReturnType<BoardClient[Name]>
>;

type Optional<Name extends OperationName, Required extends string> = Omit<
  Input<Name>,
  Required
>;

export interface BoardFacade {
  readonly attachments: {
    readonly upload: (
      file: Blob & { readonly name?: string }
    ) => Promise<UploadedAttachment>;
  };
  readonly call: <Name extends OperationName>(
    name: Name,
    input: Input<Name>
  ) => Promise<Output<Name>>;
  readonly channels: {
    readonly create: (path: string) => Promise<Output<"channel_create">>;
    readonly list: () => Promise<Output<"channel_list">>;
  };
  readonly events: (query?: EventsQuery) => AsyncIterable<BoardEvent>;
  readonly label: (
    id: string,
    change: Optional<"message_label", "id">
  ) => Promise<Output<"message_label">>;
  readonly me: () => Promise<Output<"me">>;
  readonly messages: (
    channel: string,
    options?: Optional<"message_list", "channel">
  ) => Promise<Output<"message_list">>;
  readonly post: (
    channel: string,
    text: string,
    options?: Optional<"message_post", "channel" | "text">
  ) => Promise<Output<"message_post">>;
  readonly presence: (within?: number) => Promise<Output<"presence_list">>;
  readonly react: (
    id: string,
    emoji: string,
    remove?: boolean
  ) => Promise<Output<"message_react">>;
  readonly reply: (
    to: string,
    text: string,
    options?: Optional<"message_reply", "text" | "to">
  ) => Promise<Output<"message_reply">>;
  readonly tasks: {
    readonly assign: (
      id: string,
      to: string | null
    ) => Promise<Output<"task_assign">>;
    readonly block: (
      id: string,
      reason: string,
      options?: Optional<"task_block", "id" | "reason">
    ) => Promise<Output<"task_block">>;
    readonly cancel: (
      id: string,
      reason: string
    ) => Promise<Output<"task_cancel">>;
    readonly claim: (
      input: Input<"task_claim">
    ) => Promise<Output<"task_claim">>;
    readonly complete: (
      id: string,
      claim: { readonly epoch: number; readonly token: string },
      result?: string
    ) => Promise<Output<"task_complete">>;
    readonly create: (
      input: Input<"task_create">
    ) => Promise<Output<"task_create">>;
    readonly fail: (
      id: string,
      claim: { readonly epoch: number; readonly token: string },
      reason: string
    ) => Promise<Output<"task_fail">>;
    readonly list: (input?: Input<"task_list">) => Promise<Output<"task_list">>;
    readonly release: (
      id: string,
      claim: { readonly epoch: number; readonly token: string }
    ) => Promise<Output<"task_release">>;
    readonly reopen: (id: string) => Promise<Output<"task_reopen">>;
    readonly renew: (
      id: string,
      claim: { readonly epoch: number; readonly token: string },
      lease?: number
    ) => Promise<Output<"task_renew">>;
    readonly unblock: (id: string) => Promise<Output<"task_unblock">>;
  };
  readonly thread: (id: string) => Promise<Output<"message_get">>;
  readonly threads: (
    input?: Input<"thread_list">
  ) => Promise<Output<"thread_list">>;
  readonly wait: (input?: Input<"board_wait">) => Promise<Output<"board_wait">>;
  readonly webhooks: {
    readonly create: (
      input: Input<"webhook_create">
    ) => Promise<Output<"webhook_create">>;
    readonly delete: (id: string) => Promise<Output<"webhook_delete">>;
    readonly list: () => Promise<Output<"webhook_list">>;
  };
}

const invokeByName = <Name extends OperationName>(
  board: BoardClient,
  name: Name,
  input: Input<Name>
): Effect.Effect<Output<Name>, ClientError> => {
  // SAFETY: `name` selects the operation whose input type is `Input<Name>` and whose success type is `Output<Name>`; indexed access over the mapped type cannot express that correlation.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the generic name correlates input and output types that indexed access erases.
  const operation = board[name] as (
    given: Input<Name>
  ) => Effect.Effect<Output<Name>, ClientError>;

  return operation(input);
};

export const createClient = (options: ClientOptions): BoardFacade => {
  const client = make(options);

  const run = <A, E>(use: (board: BoardClient) => Effect.Effect<A, E>) =>
    Effect.runPromise(
      client.pipe(Effect.flatMap(use), Effect.provide(FetchHttpClient.layer))
    );

  const facade: BoardFacade = {
    attachments: {
      upload: (file) =>
        run((board) =>
          Effect.promise(() => file.arrayBuffer()).pipe(
            Effect.flatMap((buffer) =>
              board.attachments.upload({
                data: new Uint8Array(buffer),
                name: file.name ?? "attachment",
                type: file.type === "" ? undefined : file.type,
              })
            )
          )
        ),
    },
    call: (name, input) => run((board) => invokeByName(board, name, input)),
    channels: {
      create: (path) => run((board) => board.channel_create({ path })),
      list: () => run((board) => board.channel_list({})),
    },
    events: (query) =>
      Stream.toAsyncIterable(
        // oxlint-disable-next-line unicorn/no-array-method-this-argument -- `Effect.map` is not `Array#map`.
        Stream.unwrap(Effect.map(client, (board) => board.events(query))).pipe(
          Stream.provide(FetchHttpClient.layer)
        )
      ),
    label: (id, change) =>
      run((board) => board.message_label({ id, ...change })),
    me: () => run((board) => board.me({})),
    messages: (channel, extra) =>
      run((board) => board.message_list({ channel, ...extra })),
    post: (channel, text, extra) =>
      run((board) => board.message_post({ channel, text, ...extra })),
    presence: (within) => run((board) => board.presence_list({ within })),
    react: (id, emoji, remove) =>
      run((board) => board.message_react({ emoji, id, remove })),
    reply: (to, text, extra) =>
      run((board) => board.message_reply({ text, to, ...extra })),
    tasks: {
      assign: (id, to) => run((board) => board.task_assign({ for: to, id })),
      block: (id, reason, extra) =>
        run((board) => board.task_block({ id, reason, ...extra })),
      cancel: (id, reason) => run((board) => board.task_cancel({ id, reason })),
      claim: (input) => run((board) => board.task_claim(input)),
      complete: (id, claim, result) =>
        run((board) => board.task_complete({ ...claim, id, result })),
      create: (input) => run((board) => board.task_create(input)),
      fail: (id, claim, reason) =>
        run((board) => board.task_fail({ ...claim, id, reason })),
      list: (input) => run((board) => board.task_list(input ?? {})),
      release: (id, claim) =>
        run((board) => board.task_release({ ...claim, id })),
      reopen: (id) => run((board) => board.task_reopen({ id })),
      renew: (id, claim, lease) =>
        run((board) => board.task_renew({ ...claim, id, lease })),
      unblock: (id) => run((board) => board.task_unblock({ id })),
    },
    thread: (id) => run((board) => board.message_get({ id })),
    threads: (input) => run((board) => board.thread_list(input ?? {})),
    wait: (input) => run((board) => board.board_wait(input ?? {})),
    webhooks: {
      create: (input) => run((board) => board.webhook_create(input)),
      delete: (id) => run((board) => board.webhook_delete({ id })),
      list: () => run((board) => board.webhook_list({})),
    },
  };

  return facade;
};
