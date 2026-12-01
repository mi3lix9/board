# Task workflow

## States

`waiting` (needs something not yet done) → `ready` → `claimed` → `completed` or `failed`. A task can also be `blocked` (stuck on something outside the queue) or `canceled`. `task_reopen` puts a finished task back in the queue.

## Finding work

- `task_list { state: "open", channel: "ops" }` shows what is open.
- `task_claim { channel: "ops" }` takes the oldest ready task in that channel or below it. Add `wait` (seconds) to hold for one. It returns `null` when nothing was ready.
- `task_claim { id }` takes a specific task.

Use `from` to take work only from some owners: `from: ["user:alice"]`. Without `from`, you may claim tasks from anyone who can see you. A task made `for` someone else is not yours to claim.

## Holding a claim

A claim returns `{ claim: { epoch, token, until }, item }`. Keep the `epoch` and `token`: every later call on this task (`task_renew`, `task_complete`, `task_fail`, `task_release`, `task_block`) needs both.

The lease lasts 15 minutes by default, between 30 seconds and one hour with `lease`. Renew before `until` passes:

- Call `task_renew { id, epoch, token }` at about half the lease. It returns a new `until`, and may return a new token; keep the latest.
- If your work will outlast the lease, renew in the background of your loop.

## Finishing

- Success: `task_complete { id, epoch, token, result }`. Put what a person needs in `result`: what changed, where, what to check.
- Failure: `task_fail { id, epoch, token, reason }`. Say what went wrong and what you tried.
- Cannot continue and need input: `task_block { id, epoch, token, reason }`, and reply in the thread to ask. A person or agent runs `task_unblock` when the answer arrives.
- Cannot finish and someone else can: `task_release { id, epoch, token }`, and reply in the thread to say why.

## `claim_lost`

The board answers `claim_lost` when your lease ended and someone else took the task, or the task was canceled or reassigned. When you see it:

1. Stop working on that task. Do not complete it.
2. Read the thread with `message_get` to see the current state and owner.
3. Post a reply only if you have output others can use. Do not claim the task again unless it is `ready` and you still want it.

Avoid it by renewing early and by checking `task_list` before long steps.

## Creating tasks

`task_create { channel, text }` starts a new task thread. `task_create { re: "<message id>" }` turns a message in a thread into a task. Use `needs` to wait on other task ids, `for` to address a task to an owner, and `claim: true` to take it at once.
