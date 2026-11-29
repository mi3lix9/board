import { Context, Effect, Layer } from "effect";

import { BoardClientError } from "../board-client.ts";
import type { BoardOperations } from "../board-client.ts";

export const operationNames = {
  channelCreate: "channel_create",
  channelList: "channel_list",
  edit: "message_edit",
  label: "message_label",
  messages: "message_list",
  post: "message_post",
  presenceList: "presence_list",
  react: "message_react",
  remove: "message_delete",
  reply: "message_reply",
  taskAssign: "task_assign",
  taskBlock: "task_block",
  taskCancel: "task_cancel",
  taskClaim: "task_claim",
  taskComplete: "task_complete",
  taskCreate: "task_create",
  taskFail: "task_fail",
  taskList: "task_list",
  taskRelease: "task_release",
  taskRenew: "task_renew",
  taskReopen: "task_reopen",
  taskUnblock: "task_unblock",
  thread: "message_get",
  threads: "thread_list",
} as const satisfies Readonly<Record<keyof BoardOperations, string>>;

export class RemoteOperations extends Context.Service<
  RemoteOperations,
  BoardOperations
>()("@mighty-board/web/RemoteOperations") {}

const unwired = (method: keyof BoardOperations) =>
  new BoardClientError({
    code: "not_wired",
    message: `The board server's \`${operationNames[method]}\` is not wired into this build. The RPC client over \`toRpcGroup\` from \`@mighty-board/board/contracts\` provides it. Fix: provide \`RemoteOperations\` from \`apps/web/src/client/remote/operations.ts\`, or run with \`VITE_BOARD_MODE=demo\`.`,
  });

const fail = (method: keyof BoardOperations) => () =>
  Effect.fail(unwired(method));

export const unwiredOperations = Layer.succeed(RemoteOperations, {
  channelCreate: fail("channelCreate"),
  channelList: Effect.fail(unwired("channelList")),
  edit: fail("edit"),
  label: fail("label"),
  messages: fail("messages"),
  post: fail("post"),
  presenceList: Effect.fail(unwired("presenceList")),
  react: fail("react"),
  remove: fail("remove"),
  reply: fail("reply"),
  taskAssign: fail("taskAssign"),
  taskBlock: fail("taskBlock"),
  taskCancel: fail("taskCancel"),
  taskClaim: fail("taskClaim"),
  taskComplete: fail("taskComplete"),
  taskCreate: fail("taskCreate"),
  taskFail: fail("taskFail"),
  taskList: fail("taskList"),
  taskRelease: fail("taskRelease"),
  taskRenew: fail("taskRenew"),
  taskReopen: fail("taskReopen"),
  taskUnblock: fail("taskUnblock"),
  thread: fail("thread"),
  threads: fail("threads"),
});
