/* oxlint-disable max-classes-per-file -- Each Command.Service is a class; the app root runs all eight and they share one capture pattern. */
import { Command } from "@effect/ui";
import { Effect, Match, Redacted, Schema } from "effect";

import { platformCallbackURL } from "#lib/safe-next";

import { taskRef } from "../../domain/board-selectors.ts";
import { BoardClient } from "../board-client.ts";
import type { BoardClientError } from "../board-client.ts";
import { AppMessage, BoardAction } from "./model.ts";
import type { BoardActionValue } from "./model.ts";

const failed = (error: BoardClientError) =>
  AppMessage.FailedBoardAction({ code: error.code, message: error.message });

const perform = (action: BoardActionValue) =>
  BoardClient.use((client) =>
    Match.value(action).pipe(
      Match.tagsExhaustive({
        Assign: ({ for: assignee, id }) =>
          client
            .taskAssign({ for: assignee, id })
            .pipe(Effect.as(`Assigned ${taskRef(id)}`)),
        Block: ({ id, reason }) =>
          client
            .taskBlock({ id, reason })
            .pipe(Effect.as(`Blocked ${taskRef(id)}`)),
        Cancel: ({ id, reason }) =>
          client
            .taskCancel({ id, reason })
            .pipe(Effect.as(`Canceled ${taskRef(id)}`)),
        Claim: ({ from, id, lease }) =>
          client
            .taskClaim({
              from: from === undefined ? undefined : [from],
              id,
              lease,
            })
            .pipe(Effect.as(`Claimed ${taskRef(id)}`)),
        Complete: ({ id, result }) =>
          client
            .taskComplete({ id, result })
            .pipe(Effect.as(`Completed ${taskRef(id)}`)),
        CreateTask: ({ channel, text }) =>
          client
            .taskCreate({ channel, text })
            .pipe(Effect.map((item) => `Opened ${taskRef(item.message.id)}`)),
        Fail: ({ id, reason }) =>
          client
            .taskFail({ id, reason })
            .pipe(Effect.as(`Failed ${taskRef(id)}`)),
        Label: ({ id, key, value }) =>
          client
            .label({ id, set: { [key]: value } })
            .pipe(Effect.as(`Labelled ${key}=${value}`)),
        Post: ({ channel, text }) =>
          client
            .post({ channel, text })
            .pipe(Effect.as(`Posted in #${channel}`)),
        React: ({ emoji, id, remove }) =>
          client.react({ emoji, id, remove }).pipe(Effect.as("")),
        Release: ({ id }) =>
          client.taskRelease({ id }).pipe(Effect.as(`Released ${taskRef(id)}`)),
        Renew: ({ id }) =>
          client.taskRenew({ id }).pipe(Effect.as(`Renewed ${taskRef(id)}`)),
        Reopen: ({ id }) =>
          client.taskReopen({ id }).pipe(Effect.as(`Reopened ${taskRef(id)}`)),
        Reply: ({ text, to }) => client.reply({ text, to }).pipe(Effect.as("")),
        Unblock: ({ id }) =>
          client
            .taskUnblock({ id })
            .pipe(Effect.as(`Unblocked ${taskRef(id)}`)),
        Unlabel: ({ id, key }) =>
          client
            .label({ id, unset: [key] })
            .pipe(Effect.as(`Removed label ${key}`)),
      })
    )
  );

export class RunBoardAction extends Command.Service<RunBoardAction>()(
  "board/RunBoardAction",
  {
    args: { action: BoardAction },
    mode: "concurrent",
    success: AppMessage,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* captureClient() {
      const client = yield* BoardClient;

      return ({ action }) =>
        perform(action).pipe(
          Effect.provideService(BoardClient, client),
          Effect.match({
            onFailure: failed,
            onSuccess: (label) => AppMessage.SucceededBoardAction({ label }),
          })
        );
    })
  );
}

export class LoadMe extends Command.Service<LoadMe>()("board/LoadMe", {
  args: {},
  success: AppMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* captureClient() {
      const client = yield* BoardClient;

      return () =>
        client.me.pipe(
          Effect.match({
            onFailure: failed,
            onSuccess: (me) => AppMessage.LoadedMe({ actor: me.actor }),
          })
        );
    })
  );
}

export class SignIn extends Command.Service<SignIn>()("board/SignIn", {
  args: {
    create: Schema.Boolean,
    email: Schema.String,
    name: Schema.String,
    password: Schema.Redacted(Schema.String),
  },
  success: AppMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* captureClient() {
      const client = yield* BoardClient;

      return ({ create, email, name, password }) =>
        (create
          ? client.signUp({ email, name, password: Redacted.value(password) })
          : client.signIn({ email, password: Redacted.value(password) })
        ).pipe(
          Effect.match({
            onFailure: (error) =>
              AppMessage.FailedSignIn({ message: error.message }),
            onSuccess: (me) => AppMessage.SucceededSignIn({ actor: me.actor }),
          })
        );
    })
  );
}

export class LoadPlatforms extends Command.Service<LoadPlatforms>()(
  "board/LoadPlatforms",
  {
    args: {},
    success: AppMessage,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* captureClient() {
      const client = yield* BoardClient;

      return () =>
        client.platforms.pipe(
          Effect.orElseSucceed(() => []),
          Effect.map((platforms) => AppMessage.LoadedPlatforms({ platforms }))
        );
    })
  );
}

export class StartPlatformSignIn extends Command.Service<StartPlatformSignIn>()(
  "board/StartPlatformSignIn",
  {
    args: { next: Schema.NullOr(Schema.String), providerId: Schema.String },
    success: AppMessage,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* captureClient() {
      const client = yield* BoardClient;

      return ({ next, providerId }) =>
        Effect.sync(() =>
          platformCallbackURL(next, window.location.origin)
        ).pipe(
          Effect.flatMap((callbackURL) =>
            client.platformSignIn({ callbackURL, providerId })
          ),
          Effect.match({
            onFailure: (error) =>
              AppMessage.FailedSignIn({ message: error.message }),
            onSuccess: (url) => AppMessage.LeavingForPlatform({ url }),
          })
        );
    })
  );
}

export class LoadTokens extends Command.Service<LoadTokens>()(
  "board/LoadTokens",
  {
    args: {},
    success: AppMessage,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* captureClient() {
      const client = yield* BoardClient;

      return () =>
        client.tokenList.pipe(
          Effect.match({
            onFailure: (error) =>
              AppMessage.FailedTokens({ message: error.message }),
            onSuccess: (list) => AppMessage.LoadedTokens({ list }),
          })
        );
    })
  );
}

export class CreateToken extends Command.Service<CreateToken>()(
  "board/CreateToken",
  {
    args: { name: Schema.String },
    success: AppMessage,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* captureClient() {
      const client = yield* BoardClient;

      return ({ name }) =>
        client.tokenCreate({ name }).pipe(
          Effect.match({
            onFailure: (error) =>
              AppMessage.FailedTokens({ message: error.message }),
            onSuccess: (created) =>
              AppMessage.SucceededCreateToken({ secret: created.secret }),
          })
        );
    })
  );
}

export class RevokeToken extends Command.Service<RevokeToken>()(
  "board/RevokeToken",
  {
    args: { id: Schema.String },
    success: AppMessage,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* captureClient() {
      const client = yield* BoardClient;

      return ({ id }) =>
        client.tokenRevoke({ id }).pipe(
          Effect.flatMap(() => client.tokenList),
          Effect.match({
            onFailure: (error) =>
              AppMessage.FailedTokens({ message: error.message }),
            onSuccess: (list) => AppMessage.LoadedTokens({ list }),
          })
        );
    })
  );
}

export const WaitBeforeDismissal = Command.make(
  "WaitBeforeDismissal",
  { args: { id: Schema.Finite } },
  ({ id }) =>
    Effect.as(Effect.sleep("5 seconds"), AppMessage.CompletedDismissal({ id }))
);
