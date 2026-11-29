import { implement } from "@mighty-board/capability/implement";
import { Effect } from "effect";

import { Board } from "./board.ts";
import type { BoardService } from "./board.ts";
import {
  boardEvents,
  boardWait,
  channelCreate,
  channelList,
  integrationLink,
  integrationList,
  integrationProviders,
  integrationUnlink,
  me,
  messageDelete,
  messageEdit,
  messageGet,
  messageLabel,
  messageList,
  messagePost,
  messageReact,
  messageReply,
  presenceList,
  taskAssign,
  taskBlock,
  taskCancel,
  taskClaim,
  taskComplete,
  taskCreate,
  taskFail,
  taskList,
  taskReopen,
  taskRelease,
  taskRenew,
  taskUnblock,
  telegramSetWebhook,
  threadList,
  webhookCreate,
  webhookDelete,
  webhookList,
} from "./contracts.ts";
import { CurrentActor } from "./current-actor.ts";
import { Forbidden, InvalidRequest } from "./errors.ts";
import type { BoardError } from "./errors.ts";
import { Integrations } from "./integrations.ts";
import type { Actor } from "./schema.ts";

const DEFAULT_PRESENCE_SECONDS = 300;

const asCaller = <A>(
  use: (board: BoardService, caller: Actor) => Effect.Effect<A, BoardError>
) =>
  Effect.gen(function* asCallerOf() {
    const board = yield* Board;
    const caller = yield* CurrentActor;

    return yield* use(board, caller);
  });

export const boardCapabilities = [
  implement(me, () => asCaller((board, caller) => board.me(caller))),
  implement(channelList, () =>
    asCaller((board, caller) => board.channelList(caller))
  ),
  implement(channelCreate, (input) =>
    asCaller((board, caller) => board.channelCreate(caller, input))
  ),
  implement(messagePost, (input) =>
    asCaller((board, caller) => board.post(caller, input))
  ),
  implement(messageReply, (input) =>
    asCaller((board, caller) => board.reply(caller, input))
  ),
  implement(messageGet, (input) =>
    asCaller((board, caller) => board.thread(caller, input))
  ),
  implement(messageList, (input) =>
    asCaller((board, caller) => board.messages(caller, input))
  ),
  implement(threadList, (input) =>
    asCaller((board, caller) => board.threads(caller, input))
  ),
  implement(messageEdit, (input) =>
    asCaller((board, caller) => board.edit(caller, input))
  ),
  implement(messageDelete, (input) =>
    asCaller((board, caller) => board.remove(caller, input))
  ),
  implement(messageReact, (input) =>
    asCaller((board, caller) => board.react(caller, input))
  ),
  implement(messageLabel, (input) =>
    asCaller((board, caller) => board.label(caller, input))
  ),
  implement(boardWait, ({ after, all, filter, timeout }) =>
    asCaller((board, caller) =>
      board.wait(caller, { after, all, filter, timeoutSeconds: timeout })
    )
  ),
  implement(boardEvents, (input) =>
    asCaller((board, caller) => board.events(caller, input))
  ),
  implement(taskCreate, (input) =>
    asCaller((board, caller) => board.taskCreate(caller, input))
  ),
  implement(taskList, (input) =>
    asCaller((board, caller) => board.taskList(caller, input))
  ),
  implement(taskClaim, ({ channel, from, id, labels, lease, wait }) =>
    asCaller((board, caller) => {
      if (id !== undefined) {
        return board.taskClaim(caller, { from, id, lease });
      }

      if (channel !== undefined) {
        return board.taskClaimReady(caller, {
          channel,
          from,
          labels,
          lease,
          waitSeconds: wait,
        });
      }

      return Effect.fail(
        new InvalidRequest({
          message:
            "task_claim needs an `id` or a `channel`. Fix: pass the task's id, or a channel path to take its oldest ready task.",
        })
      );
    })
  ),
  implement(taskRenew, (input) =>
    asCaller((board, caller) => board.taskRenew(caller, input))
  ),
  implement(taskRelease, (input) =>
    asCaller((board, caller) => board.taskRelease(caller, input))
  ),
  implement(taskComplete, (input) =>
    asCaller((board, caller) => board.taskComplete(caller, input))
  ),
  implement(taskFail, (input) =>
    asCaller((board, caller) => board.taskFail(caller, input))
  ),
  implement(taskBlock, (input) =>
    asCaller((board, caller) => board.taskBlock(caller, input))
  ),
  implement(taskUnblock, (input) =>
    asCaller((board, caller) => board.taskUnblock(caller, input))
  ),
  implement(taskCancel, (input) =>
    asCaller((board, caller) => board.taskCancel(caller, input))
  ),
  implement(taskReopen, (input) =>
    asCaller((board, caller) => board.taskReopen(caller, input))
  ),
  implement(taskAssign, (input) =>
    asCaller((board, caller) => board.taskAssign(caller, input))
  ),
  implement(presenceList, ({ within }) =>
    asCaller((board, caller) =>
      board.presenceList(caller, within ?? DEFAULT_PRESENCE_SECONDS)
    )
  ),
  implement(integrationList, () =>
    asCaller((board, caller) => board.integrationList(caller))
  ),
  implement(integrationLink, (input) =>
    asCaller((board, caller) => board.integrationLink(caller, input))
  ),
  implement(integrationUnlink, (input) =>
    asCaller((board, caller) => board.integrationUnlink(caller, input))
  ),
  implement(integrationProviders, () =>
    Effect.gen(function* listProviders() {
      const integrations = yield* Integrations;

      return yield* integrations.providers;
    })
  ),
  implement(telegramSetWebhook, () =>
    Effect.gen(function* setTelegramWebhook() {
      const integrations = yield* Integrations;
      const board = yield* Board;
      const caller = yield* CurrentActor;
      const identity = yield* board.me(caller);

      if (
        !identity.can.some(
          (grant) => grant.channels === "*" && grant.can.includes("manage")
        )
      ) {
        return yield* new Forbidden({
          message:
            "Not allowed to set the Telegram webhook. Fix: ask an owner with manage on every channel.",
        });
      }

      return yield* integrations.telegramSetWebhook;
    })
  ),
  implement(webhookCreate, (input) =>
    asCaller((board, caller) => board.webhookCreate(caller, input))
  ),
  implement(webhookList, () =>
    asCaller((board, caller) => board.webhookList(caller))
  ),
  implement(webhookDelete, (input) =>
    asCaller((board, caller) => board.webhookDelete(caller, input))
  ),
] as const;
