/* oxlint-disable max-classes-per-file -- The client port and its one tagged error are read together as the contract views talk to. */
import { ActorSchema } from "@mighty-board/board";
import type {
  BoardEvent,
  ChannelView,
  MessageView,
  PostInput,
  Presence,
  ReplyInput,
  TaskCreateInput,
  TaskItem,
  TaskListInput,
  TaskListPage,
  ThreadListInput,
  ThreadSummary,
  ThreadView,
} from "@mighty-board/board";
import { Context, Schema } from "effect";
import type { Effect, Stream } from "effect";

export class BoardClientError extends Schema.TaggedError<
  BoardClientError,
  { readonly brand: unique symbol }
>()("BoardClientError", { code: Schema.String, message: Schema.String }) {}

export const MeSchema = Schema.Struct({
  actor: ActorSchema,
  display: Schema.String,
});

export type MeValue = typeof MeSchema.Type;

export const ApiTokenSchema = Schema.Struct({
  createdAt: Schema.Finite,
  id: Schema.String,
  name: Schema.String,
  start: Schema.NullOr(Schema.String),
});

export type ApiToken = typeof ApiTokenSchema.Type;

export const PlatformSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
});

export type Platform = typeof PlatformSchema.Type;

export const BoardModeSchema = Schema.Literals(["demo", "remote"]);

export type BoardMode = typeof BoardModeSchema.Type;

type Call<I, A> = (input: I) => Effect.Effect<A, BoardClientError>;

export interface BoardClientService {
  readonly channelCreate: Call<{ readonly path: string }, ChannelView>;
  readonly channelList: Effect.Effect<readonly ChannelView[], BoardClientError>;
  readonly edit: Call<
    { readonly id: string; readonly text: string },
    MessageView
  >;
  readonly events: (
    after: string
  ) => Stream.Stream<BoardEvent, BoardClientError>;
  readonly label: Call<
    {
      readonly id: string;
      readonly set?: Readonly<Record<string, string>> | undefined;
      readonly unset?: readonly string[] | undefined;
    },
    MessageView
  >;
  readonly me: Effect.Effect<MeValue, BoardClientError>;
  readonly messages: Call<
    { readonly after?: string | undefined; readonly channel: string },
    { readonly cursor: string; readonly messages: readonly MessageView[] }
  >;
  readonly mode: BoardMode;
  readonly platformSignIn: Call<
    { readonly callbackURL: string; readonly providerId: string },
    string
  >;
  readonly platforms: Effect.Effect<readonly Platform[], BoardClientError>;
  readonly post: Call<PostInput, MessageView>;
  readonly presenceList: Effect.Effect<readonly Presence[], BoardClientError>;
  readonly react: Call<
    {
      readonly emoji: string;
      readonly id: string;
      readonly remove?: boolean | undefined;
    },
    MessageView
  >;
  readonly remove: Call<{ readonly id: string }, MessageView>;
  readonly reply: Call<ReplyInput, MessageView>;
  readonly signIn: Call<
    { readonly email: string; readonly password: string },
    MeValue
  >;
  readonly signUp: Call<
    {
      readonly email: string;
      readonly name: string;
      readonly password: string;
    },
    MeValue
  >;
  readonly taskAssign: Call<
    { readonly for: string | null; readonly id: string },
    TaskItem
  >;
  readonly taskBlock: Call<
    { readonly id: string; readonly reason: string },
    TaskItem
  >;
  readonly taskCancel: Call<
    { readonly id: string; readonly reason: string },
    TaskItem
  >;
  readonly taskClaim: Call<
    {
      readonly from?: readonly string[] | undefined;
      readonly id: string;
      readonly lease?: number | undefined;
    },
    TaskItem
  >;
  readonly taskComplete: Call<
    { readonly id: string; readonly result?: string | undefined },
    TaskItem
  >;
  readonly taskCreate: Call<TaskCreateInput, TaskItem>;
  readonly taskFail: Call<
    { readonly id: string; readonly reason: string },
    TaskItem
  >;
  readonly taskList: Call<TaskListInput, TaskListPage>;
  readonly taskRelease: Call<{ readonly id: string }, TaskItem>;
  readonly taskRenew: Call<{ readonly id: string }, TaskItem>;
  readonly taskReopen: Call<{ readonly id: string }, TaskItem>;
  readonly taskUnblock: Call<{ readonly id: string }, TaskItem>;
  readonly thread: Call<{ readonly id: string }, ThreadView>;
  readonly threads: Call<
    ThreadListInput,
    {
      readonly older: string | null;
      readonly threads: readonly ThreadSummary[];
    }
  >;
  readonly tokenCreate: Call<
    { readonly name: string },
    { readonly secret: string; readonly token: ApiToken }
  >;
  readonly tokenList: Effect.Effect<readonly ApiToken[], BoardClientError>;
  readonly tokenRevoke: Call<{ readonly id: string }, void>;
}

export type AccountMethods =
  | "me"
  | "platformSignIn"
  | "platforms"
  | "signIn"
  | "signUp"
  | "tokenCreate"
  | "tokenList"
  | "tokenRevoke";

export type BoardOperations = Omit<
  BoardClientService,
  AccountMethods | "events" | "mode"
>;

export class BoardClient extends Context.Service<
  BoardClient,
  BoardClientService
>()("@mighty-board/web/BoardClient") {}

export const notInDemo = (what: string) =>
  new BoardClientError({
    code: "demo_mode",
    message: `${what} needs the board server. The demo runs the engine in this tab. Fix: start the server and open the app without \`VITE_BOARD_MODE=demo\`.`,
  });
