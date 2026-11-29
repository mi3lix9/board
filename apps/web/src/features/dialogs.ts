import { Dialog } from "@effect/ui-kit";
import { constUndefined } from "effect/Function";

import { buttonVariants } from "#ui/button";
import {
  DialogBackdrop,
  DialogBody,
  DialogCloseIcon,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
  DialogViewport,
} from "#ui/dialog";

import { AppMessage } from "../client/app/model.ts";
import type { AppModel } from "../client/app/model.ts";
import { taskRef } from "../domain/board-selectors.ts";
import type { H } from "./parts.ts";

const titles = {
  block: "Block this task",
  cancel: "Cancel this task",
  fail: "Fail this task",
} as const;

const prompts = {
  block:
    "Say what a person has to do before an agent can carry on. It shows in their needs-you inbox.",
  cancel: "Say why the task is no longer needed. Canceling can't be undone.",
  fail: "Say what went wrong. The owner can reopen it.",
} as const;

export const ReasonDialog = (h: H, model: AppModel) => {
  const { dialog } = model;

  return Dialog(h, {
    key: "reason",
    onEmit: {
      RequestedClose: () => AppMessage.RequestedCloseDialog(),
      RequestedOpen: constUndefined,
      Settled: constUndefined,
    },
    props: { open: dialog !== null },
    view: (parts) =>
      h.div(
        parts.portal(h.dialog)?.children(
          DialogBackdrop(h, parts),
          DialogViewport(h, parts).children(
            DialogPopup(h, parts).children(
              dialog !== null &&
                h.form
                  .class("flex flex-col gap-4")
                  .on("submit", AppMessage.SubmittedReason())
                  .children(
                    DialogHeader(h).children(
                      DialogTitle(h, parts).children(
                        `${titles[dialog.kind]} · ${taskRef(dialog.id)}`
                      ),
                      DialogDescription(h, parts).children(prompts[dialog.kind])
                    ),
                    DialogBody(h).children(
                      h.label.class("field").children(
                        h.span("reason"),
                        h.textarea
                          .attrs({ "aria-label": "Reason", required: "" })
                          .value(dialog.reason)
                          .on("input", ({ value }) =>
                            AppMessage.UpdatedReason({ reason: value })
                          )
                      )
                    ),
                    DialogFooter(h).children(
                      parts
                        .close(
                          h.button.class(buttonVariants({ variant: "outline" }))
                        )
                        .children("Back"),
                      h.button
                        .class(
                          buttonVariants({
                            variant:
                              dialog.kind === "cancel"
                                ? "destructive"
                                : "default",
                          })
                        )
                        .attrs({ type: "submit" })
                        .disabled(dialog.reason.trim().length === 0)
                        .children(submitLabels[dialog.kind])
                    )
                  ),
              DialogCloseIcon(h, parts)
            )
          )
        )
      ),
  });
};

const submitLabels = {
  block: "Block",
  cancel: "Cancel task",
  fail: "Fail",
} as const;

const keys: readonly (readonly [string, string])[] = [
  ["g n · g a · g t · g c", "needs you · activity · tasks · channels"],
  ["j / k", "next / previous row"],
  ["Enter", "open the thread pane on the focused row"],
  ["Esc", "close the pane or dialog"],
  ["r · c", "reply in the open thread · new thread in this channel"],
  ["e", "react 👀 on the open thread"],
  [
    "x then c / f / b / r / u",
    "task: complete · fail · block · release · unblock",
  ],
  [".", "jump to the newest event"],
  ["?", "this help"],
];

export const HelpDialog = (h: H, model: AppModel) =>
  Dialog(h, {
    key: "help",
    onEmit: {
      RequestedClose: () => AppMessage.RequestedCloseHelp(),
      RequestedOpen: constUndefined,
      Settled: constUndefined,
    },
    props: { open: model.help },
    view: (parts) =>
      h.div(
        parts
          .portal(h.dialog)
          ?.children(
            DialogBackdrop(h, parts),
            DialogViewport(h, parts).children(
              DialogPopup(h, parts, { size: "lg" }).children(
                DialogHeader(h).children(
                  DialogTitle(h, parts).children("Keyboard"),
                  DialogDescription(h, parts).children(
                    "Every action can also be reached with Tab."
                  )
                ),
                h.dl
                  .class("keys")
                  .children(
                    ...keys.flatMap(([key, what]) => [
                      h.dt.key(`k-${key}`).children(h.kbd(key)),
                      h.dd.key(`d-${key}`).class("m-0").children(what),
                    ])
                  ),
                DialogCloseIcon(h, parts)
              )
            )
          )
      ),
  });
