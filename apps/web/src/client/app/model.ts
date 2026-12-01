import { UiSchema } from "@effect/ui";
import { ActorSchema, BoardEventSchema } from "@mighty-board/board";
import { Schema } from "effect";

import { BoardViewSchema } from "../../domain/board-view.ts";
import { AppRoute } from "../../routes.ts";
import {
  ApiTokenSchema,
  BoardModeSchema,
  PlatformSchema,
} from "../board-client.ts";

export const BoardAction = UiSchema.TaggedEnum({
  Assign: { for: Schema.NullOr(Schema.String), id: Schema.String },
  Block: { id: Schema.String, reason: Schema.String },
  Cancel: { id: Schema.String, reason: Schema.String },
  Claim: {
    from: Schema.optional(Schema.String),
    id: Schema.String,
    lease: Schema.Finite,
  },
  Complete: { id: Schema.String, result: Schema.optional(Schema.String) },
  CreateTask: { channel: Schema.String, text: Schema.String },
  Fail: { id: Schema.String, reason: Schema.String },
  Label: { id: Schema.String, key: Schema.String, value: Schema.String },
  Post: { channel: Schema.String, text: Schema.String },
  React: { emoji: Schema.String, id: Schema.String, remove: Schema.Boolean },
  Release: { id: Schema.String },
  Renew: { id: Schema.String },
  Reopen: { id: Schema.String },
  Reply: { text: Schema.String, to: Schema.String },
  Unblock: { id: Schema.String },
  Unlabel: { id: Schema.String, key: Schema.String },
});

export type BoardActionValue = typeof BoardAction.Type;

export const ConnectionStatusSchema = Schema.Literals([
  "connecting",
  "live",
  "reconnecting",
  "paused",
]);

export type ConnectionStatus = typeof ConnectionStatusSchema.Type;

export const ThemeSchema = Schema.Literals(["system", "light", "dark"]);

export type Theme = typeof ThemeSchema.Type;

export const ReasonKindSchema = Schema.Literals(["fail", "block", "cancel"]);

export type ReasonKind = typeof ReasonKindSchema.Type;

export const NoticeSchema = Schema.Struct({
  id: Schema.Finite,
  text: Schema.String,
  tone: Schema.Literals(["ok", "error"]),
});

export type Notice = typeof NoticeSchema.Type;

export const ReasonDialogSchema = Schema.Struct({
  id: Schema.String,
  kind: ReasonKindSchema,
  reason: Schema.String,
});

export const SignInFormSchema = Schema.Struct({
  creating: Schema.Boolean,
  email: Schema.String,
  name: Schema.String,
  error: Schema.NullOr(Schema.String),
  password: Schema.String,
  platform: Schema.NullOr(Schema.String),
  submitting: Schema.Boolean,
});

export const TokensStateSchema = Schema.Struct({
  created: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
  list: Schema.Array(ApiTokenSchema),
  loaded: Schema.Boolean,
  name: Schema.String,
});

export const LeaseWindowSchema = Schema.Struct({
  from: Schema.Finite,
  until: Schema.Finite,
});

export const AppModelSchema = Schema.Struct({
  leases: Schema.Record(Schema.String, LeaseWindowSchema),
  recent: Schema.Array(BoardEventSchema),
  catchUp: Schema.NullOr(Schema.Finite),
  connection: ConnectionStatusSchema,
  dialog: Schema.NullOr(ReasonDialogSchema),
  drafts: Schema.Record(Schema.String, Schema.String),
  focus: Schema.Finite,
  goodServiceOpen: Schema.Boolean,
  help: Schema.Boolean,
  lease: Schema.Finite,
  loadedHead: Schema.NullOr(Schema.BigInt),
  me: Schema.NullOr(ActorSchema),
  mode: BoardModeSchema,
  noticeSerial: Schema.Finite,
  notices: Schema.Array(NoticeSchema),
  now: Schema.Finite,
  pending: Schema.NullOr(Schema.Literals(["g", "x"])),
  platforms: Schema.NullOr(Schema.Array(PlatformSchema)),
  route: AppRoute,
  signIn: SignInFormSchema,
  theme: ThemeSchema,
  tokens: TokensStateSchema,
  view: BoardViewSchema,
});

export type AppModel = typeof AppModelSchema.Type;

export const AppProps = Schema.Struct({
  mode: BoardModeSchema,
  now: Schema.Finite,
  route: AppRoute,
  theme: ThemeSchema,
});

export const AppMessage = UiSchema.TaggedEnum({
  ChangedConnection: {
    attempts: Schema.Finite,
    status: ConnectionStatusSchema,
  },
  ChangedRoute: { route: AppRoute },
  ChangedSignInEmail: { value: Schema.String },
  ChangedSignInName: { value: Schema.String },
  ChangedSignInPassword: { value: Schema.String },
  ClickedSignUpToggle: {},
  ChangedTokenName: { value: Schema.String },
  ClickedAction: { action: BoardAction },
  ClickedPlatform: { id: Schema.String },
  ClickedCloseDialog: {},
  ClickedCloseHelp: {},
  ClickedDismissNotice: { id: Schema.Finite },
  ClickedReason: { id: Schema.String, kind: ReasonKindSchema },
  ClickedRetryLive: {},
  ClickedRevokeToken: { id: Schema.String },
  ClickedTheme: { theme: ThemeSchema },
  ChangedLease: { value: Schema.String },
  CompletedDismissal: { id: Schema.Finite },
  CompletedNavigation: {},
  FailedBoardAction: { code: Schema.String, message: Schema.String },
  FailedSignIn: { message: Schema.String },
  FailedTokens: { message: Schema.String },
  LeavingForPlatform: { url: Schema.String },
  LoadedMe: { actor: ActorSchema },
  LoadedPlatforms: { platforms: Schema.Array(PlatformSchema) },
  LoadedTokens: { list: Schema.Array(ApiTokenSchema) },
  PressedKey: {
    editable: Schema.Boolean,
    key: Schema.String,
    modified: Schema.Boolean,
  },
  ReceivedEvents: { events: Schema.Array(BoardEventSchema) },
  RequestedCloseHelp: {},
  RequestedCloseDialog: {},
  SubmittedComposer: { key: Schema.String },
  SubmittedReason: {},
  SubmittedSignIn: {},
  SubmittedToken: {},
  SucceededBoardAction: { label: Schema.String },
  SucceededCreateToken: { secret: Schema.String },
  SucceededSignIn: { actor: ActorSchema },
  Ticked: { now: Schema.Finite },
  ToggledGoodService: { open: Schema.Boolean },
  UpdatedDraft: { key: Schema.String, text: Schema.String },
  UpdatedReason: { reason: Schema.String },
});

export type AppMessageValue = typeof AppMessage.Type;
