import { Meter } from "@effect/ui-kit";
import type { Actor } from "@mighty-board/board";

import { MeterIndicator, MeterRoot, MeterTrack } from "#ui/meter";

import { AppMessage, BoardAction } from "../client/app/model.ts";
import type {
  AppMessageValue,
  AppModel,
  BoardActionValue,
} from "../client/app/model.ts";
import { composerRef } from "../client/app/refs.ts";
import {
  leaseText,
  sameActor,
  taskRef,
  titleOf,
} from "../domain/board-selectors.ts";
import type { MessageV, TaskV } from "../domain/board-view.ts";
import { href, withThread } from "../routes.ts";
import {
  Avatar,
  Labels,
  OriginChip,
  Reactions,
  StateChip,
  Who,
  ago,
  isoTime,
  providerName,
} from "./parts.ts";
import type { H } from "./parts.ts";

const Btn = (h: H, label: string, message: AppMessageValue, primary = false) =>
  h.button
    .class("btn", primary && "primary")
    .attrs({ type: "button" })
    .on("click", message)
    .children(label);

const act = (action: BoardActionValue) => AppMessage.ClickedAction({ action });

const TaskActions = (h: H, model: AppModel, task: TaskV, me: Actor) => {
  const { id } = task;

  const reason = (kind: "fail" | "block" | "cancel") =>
    AppMessage.ClickedReason({ id, kind });

  if (task.state === "completed" || task.state === "canceled") {
    return null;
  }

  if (task.state === "claimed" && task.claim !== null) {
    if (sameActor(task.claim.actor, me)) {
      return h.div
        .class("taskacts")
        .attrs({ "aria-label": "Task actions", role: "toolbar" })
        .children(
          Btn(h, "Complete", act(BoardAction.Complete({ id })), true),
          Btn(h, "Fail…", reason("fail")),
          Btn(h, "Block…", reason("block")),
          Btn(h, "Release", act(BoardAction.Release({ id }))),
          Btn(h, "Renew", act(BoardAction.Renew({ id })))
        );
    }

    return h.div
      .class("taskacts")
      .attrs({ "aria-label": "Task actions", role: "toolbar" })
      .children(
        Btn(
          h,
          "Take over",
          act(BoardAction.Claim({ from: task.owner, id, lease: model.lease }))
        ),
        Btn(h, "Cancel…", reason("cancel"))
      );
  }

  if (task.state === "blocked") {
    return h.div
      .class("taskacts")
      .attrs({ "aria-label": "Task actions", role: "toolbar" })
      .children(
        Btn(h, "Unblock", act(BoardAction.Unblock({ id })), true),
        Btn(h, "Cancel…", reason("cancel"))
      );
  }

  if (task.state === "failed") {
    return h.div
      .class("taskacts")
      .attrs({ "aria-label": "Task actions", role: "toolbar" })
      .children(
        Btn(h, "Reopen", act(BoardAction.Reopen({ id })), true),
        Btn(h, "Cancel…", reason("cancel"))
      );
  }

  return h.div.children(
    h.div.class("claimrow").children(
      h.label.class("flex items-center gap-2").children(
        "lease (s)",
        h.input
          .attrs({
            "aria-label": "Lease length in seconds",
            inputmode: "numeric",
            max: "3600",
            min: "30",
            type: "number",
          })
          .value(String(model.lease))
          .on("change", ({ value }) => AppMessage.ChangedLease({ value }))
      ),
      Btn(
        h,
        task.state === "waiting" ? "Claim (waiting)" : "Claim",
        act(BoardAction.Claim({ id, lease: model.lease })),
        true
      )
    ),
    h.div
      .class("taskacts")
      .attrs({ "aria-label": "Task actions", role: "toolbar" })
      .children(
        Btn(h, "Block…", reason("block")),
        Btn(h, "Cancel…", reason("cancel")),
        task.for !== me.principal &&
          Btn(
            h,
            "Assign to me",
            act(BoardAction.Assign({ for: me.principal, id }))
          )
      )
  );
};

const leaseLevel = (left: number): "low" | "medium" | "high" => {
  if (left <= 0) {
    return "high";
  }

  return left < 60_000 ? "medium" : "low";
};

const Lease = (h: H, model: AppModel, task: TaskV) => {
  if (task.claim === null) {
    return null;
  }

  const left = task.claim.until - model.now;
  const window = model.leases[task.id];

  const length =
    window === undefined
      ? Math.max(left, 60_000)
      : Math.max(1, window.until - window.from);

  const seconds = Math.max(0, Math.round(left / 1000));
  const hurry = left > 0 && left < 60_000;

  return h.div
    .class("lease", hurry && "hurry", left <= 0 && "expired")
    .children(
      h.div.class("row").children(
        h.span
          .class("muted")
          .children(
            left <= 0
              ? "lease ran out · ready again on the next write"
              : "lease left"
          ),
        h.span
          .class("clock")
          .attrs({ "aria-live": hurry ? "polite" : "off" })
          .children(leaseText(left))
      ),
      Meter(h, {
        props: {
          max: Math.round(length / 1000),
          min: 0,
          value: Math.min(seconds, Math.round(length / 1000)),
          valueText: `${leaseText(left)} of the lease left`,
        },
        view: (meter) =>
          MeterRoot(h, meter, {
            class: "lease-meter mt-1",
            level: leaseLevel(left),
            size: "sm",
          }).children(
            MeterTrack(h, meter, {
              class: "border border-rule bg-secondary",
            }).children(MeterIndicator(h, meter, { class: "track-fill" }))
          ),
      })
    );
};

const TaskHead = (
  h: H,
  model: AppModel,
  task: TaskV,
  root: MessageV,
  me: Actor
) => {
  const needs = task.needs.flatMap((id) => {
    const need = model.view.tasks[id];
    const message = model.view.messages[id];

    return need === undefined || message === undefined
      ? []
      : [{ message, need }];
  });

  return h.section
    .class("taskhead")
    .attrs({ "aria-label": "Task" })
    .children(
      h.div
        .class("flex flex-wrap items-center gap-2")
        .children(
          StateChip(h, task.state),
          h.span
            .class("muted")
            .children(`${taskRef(task.id)} · epoch ${task.epoch}`)
        ),
      h.h3(titleOf(root)),
      h.dl
        .class("facts")
        .children(
          task.claim !== null && h.dt("held by"),
          task.claim !== null && h.dd(Who(h, task.claim.actor)),
          h.dt("owner"),
          h.dd(task.owner),
          h.dt("for"),
          h.dd(task.for ?? "anyone"),
          needs.length > 0 && h.dt("needs"),
          needs.length > 0 &&
            h.dd.children(
              ...needs.map(({ message, need }) =>
                h.div
                  .key(need.id)
                  .children(
                    h.a
                      .attrs({ href: href(withThread(model.route, need.id)) })
                      .children(`${taskRef(need.id)} “${titleOf(message)}”`),
                    " ",
                    StateChip(h, need.state)
                  )
              )
            ),
          task.blocked !== null && h.dt("blocked"),
          task.blocked !== null && h.dd(task.blocked.reason),
          task.reason !== null &&
            h.dt(task.state === "canceled" ? "canceled" : "failure"),
          task.reason !== null && h.dd(task.reason),
          task.result !== null && h.dt("result"),
          task.result !== null && h.dd(task.result)
        ),
      Lease(h, model, task),
      root.externals.length > 0 &&
        h.div.class("synced").children(
          ...root.externals.map((ref) =>
            h.span
              .key(`${ref.provider}:${ref.external}`)
              .class("chip")
              .children(`⇄ ${providerName(ref.provider)} ${ref.external}`)
          )
        ),
      TaskActions(h, model, task, me)
    );
};

const Message = (
  h: H,
  model: AppModel,
  message: MessageV,
  me: Actor,
  root: boolean
) =>
  h.article
    .key(message.id)
    .class(
      "msg",
      message.deleted && "deleted",
      model.loadedHead !== null && message.seq > model.loadedHead && "ev new"
    )
    .children(
      Avatar(h, message.by),
      h.div.children(
        h.div.class("head").children(
          Who(h, message.by),
          h.span
            .class("muted text-xs")
            .attrs({ title: isoTime(message.at) })
            .children(ago(model.now, message.at)),
          message.edited && h.span.class("muted text-xs").children("edited"),
          OriginChip(h, message)
        ),
        h.p
          .class("body")
          .children(message.deleted ? "message deleted" : message.text),
        !message.deleted && Labels(h, message, root),
        !message.deleted && Reactions(h, message, me, root)
      )
    );

const LabelForm = (h: H, model: AppModel, id: string) => {
  const key = `label:${id}`;
  const draft = model.drafts[key] ?? "";

  const [name, value] = draft.includes("=")
    ? [draft.slice(0, draft.indexOf("=")), draft.slice(draft.indexOf("=") + 1)]
    : [draft, ""];

  return h.form
    .class("mt-2 flex items-center gap-2 text-xs")
    .attrs({ "aria-label": "Add a label" })
    .on(
      "submit",
      name.trim() === "" || value.trim() === ""
        ? AppMessage.UpdatedDraft({ key, text: draft })
        : AppMessage.ClickedAction({
            action: BoardAction.Label({
              id,
              key: name.trim(),
              value: value.trim(),
            }),
          })
    )
    .children(
      h.input
        .class(
          "w-40 rounded border border-rule bg-background px-1.5 py-0.5 text-foreground"
        )
        .attrs({
          "aria-label": "Label as key=value",
          placeholder: "label key=value",
        })
        .value(draft)
        .on("input", ({ value: text }) =>
          AppMessage.UpdatedDraft({ key, text })
        ),
      h.button
        .class("btn sm ghost")
        .attrs({ type: "submit" })
        .children("add label")
    );
};

export const ThreadPane = (h: H, model: AppModel, id: string, me: Actor) => {
  const thread = model.view.threads[id];
  const root = model.view.messages[id];
  const close = href(withThread(model.route));

  const header = h.div.class("bar").children(
    h.h1("thread"),
    root !== undefined && h.span.class("muted").children(`in #${root.channel}`),
    h.a
      .class("close")
      .attrs({
        "aria-keyshortcuts": "Escape",
        "aria-label": "Close thread",
        href: close,
      })
      .children("×")
  );

  if (thread === undefined || root === undefined) {
    return h.aside
      .class("pane")
      .attrs({ "aria-label": "Thread" })
      .children(
        header,
        h.div
          .class("thread")
          .children(
            model.loadedHead === null
              ? h.p.class("loading").children("Loading…")
              : h.div
                  .class("empty")
                  .children(
                    h.b("This thread doesn't exist."),
                    h.span("It may have been deleted. "),
                    h.a.attrs({ href: close }).children("Close")
                  )
          )
      );
  }

  const task = model.view.tasks[id];
  const key = `thread:${id}`;
  const draft = model.drafts[key] ?? "";

  return h.aside
    .class("pane")
    .attrs({ "aria-label": "Thread" })
    .children(
      header,
      task !== undefined && TaskHead(h, model, task, root, me),
      h.div.class("thread").children(
        Message(h, model, root, me, true),
        LabelForm(h, model, id),
        h.div.class("mt-4").children(
          ...thread.replies.flatMap((replyId) => {
            const reply = model.view.messages[replyId];

            return reply === undefined
              ? []
              : [Message(h, model, reply, me, false)];
          })
        )
      ),
      h.form
        .class("composer")
        .attrs({ "aria-label": "Reply" })
        .on("submit", AppMessage.SubmittedComposer({ key }))
        .children(
          h.textarea
            .ref(composerRef)
            .attrs({
              "aria-keyshortcuts": "r",
              "aria-label": "Reply to thread",
              placeholder: "reply to thread…",
              rows: "3",
            })
            .value(draft)
            .on("input", ({ value }) =>
              AppMessage.UpdatedDraft({ key, text: value })
            )
            .on(
              "keydown",
              ({ ctrl, key: pressed, meta }) =>
                (ctrl || meta) && pressed === "Enter"
                  ? AppMessage.SubmittedComposer({ key })
                  : undefined,
              { preventDefault: true }
            ),
          h.div.class("tools").children(
            h.span
              .class("asme")
              .children(Avatar(h, me, "sm"), ` as ${me.principal}`),
            root.externals[0] !== undefined &&
              h.span(`⇄ also to ${providerName(root.externals[0].provider)}`),
            h.button
              .class("btn primary")
              .attrs({ type: "submit" })
              .disabled(draft.trim().length === 0)
              .children("send")
          )
        )
    );
};
