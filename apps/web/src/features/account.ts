import { AppMessage } from "../client/app/model.ts";
import type { AppModel } from "../client/app/model.ts";
import type { Platform } from "../client/board-client.ts";
import { Section, ago, navHref } from "./parts.ts";
import type { H } from "./parts.ts";

const submitLabel = (model: AppModel): string => {
  if (model.signIn.submitting) {
    return "Working…";
  }

  return model.signIn.creating ? "Create account" : "Sign in";
};

export const platformsShown = (model: AppModel): readonly Platform[] =>
  model.mode === "demo" ? [] : (model.platforms ?? []);

export const PlatformChoices = (
  h: H,
  platforms: readonly Platform[],
  busy: string | null,
  blocked: boolean
) =>
  platforms.length > 0 &&
  h.div.class("platforms").children(
    h.ul.attrs({ "aria-label": "Sign in with a platform" }).children(
      ...platforms.map((platform) =>
        h.li.key(platform.id).children(
          h.button
            .class("btn w-full py-1.5")
            .attrs({
              "aria-busy": busy === platform.id ? "true" : "false",
              "data-platform": platform.id,
              type: "button",
            })
            .disabled(blocked || busy !== null)
            .on("click", AppMessage.ClickedPlatform({ id: platform.id }))
            .children(
              busy === platform.id
                ? `Opening ${platform.name}…`
                : `Continue with ${platform.name}`
            )
        )
      )
    ),
    h.p.class("divider").attrs({ role: "separator" }).children(h.span("or"))
  );

export const SignInPage = (h: H, model: AppModel) =>
  h.main.class("signin").children(
    h.form
      .attrs({ "aria-label": "Sign in" })
      .on("submit", AppMessage.SubmittedSignIn())
      .children(
        h.h1
          .class("mt-0 text-base")
          .children(
            model.signIn.creating
              ? "Create your account"
              : "Sign in to mighty-board"
          ),
        model.mode === "demo" &&
          h.p
            .class("note")
            .children(
              "This is the demo: the board runs in this tab and you are ada. ",
              h.a.attrs({ href: navHref.needs }).children("Open the board")
            ),
        PlatformChoices(
          h,
          platformsShown(model),
          model.signIn.platform,
          model.signIn.submitting
        ),
        model.signIn.creating &&
          h.label.class("field").children(
            h.span("name"),
            h.input
              .attrs({ autocomplete: "name", name: "name", required: "" })
              .value(model.signIn.name)
              .on("input", ({ value }) =>
                AppMessage.ChangedSignInName({ value })
              )
          ),
        h.label.class("field").children(
          h.span("email"),
          h.input
            .attrs({
              autocomplete: "email",
              name: "email",
              required: "",
              type: "email",
            })
            .value(model.signIn.email)
            .on("input", ({ value }) =>
              AppMessage.ChangedSignInEmail({ value })
            )
        ),
        h.label.class("field").children(
          h.span("password"),
          h.input
            .attrs({
              autocomplete: model.signIn.creating
                ? "new-password"
                : "current-password",
              name: "password",
              required: "",
              type: "password",
            })
            .value(model.signIn.password)
            .on("input", ({ value }) =>
              AppMessage.ChangedSignInPassword({ value })
            )
        ),
        model.signIn.error !== null &&
          h.p
            .class("alert")
            .attrs({ role: "alert" })
            .children(model.signIn.error),
        h.button
          .class("btn primary w-full py-1.5")
          .attrs({ type: "submit" })
          .disabled(model.signIn.submitting || model.signIn.platform !== null)
          .children(submitLabel(model)),
        h.p.class("note mt-4").children(
          model.signIn.creating ? "Have an account? " : "No account? ",
          h.button
            .class("cursor-pointer border-0 bg-transparent p-0 underline")
            .attrs({ type: "button" })
            .on("click", AppMessage.ClickedSignUpToggle())
            .children(model.signIn.creating ? "Sign in" : "Sign up")
        )
      )
  );

export const TokensView = (h: H, model: AppModel) => {
  const disabled = model.mode === "demo";

  return h.div.class("max-w-2xl").children(
    Section(h, "api tokens"),
    h.p
      .class("note")
      .children(
        "A token lets an app or agent act as you. Send it as ",
        h.code("Authorization: Bearer mbk_…"),
        " and name the agent with ",
        h.code("X-Board-As: claude"),
        "."
      ),
    disabled &&
      h.p
        .class("alert")
        .attrs({ role: "status" })
        .children(
          "Tokens need the board server. The demo runs the engine in this tab, so this page is read-only."
        ),
    model.tokens.created !== null &&
      h.div
        .class("secret")
        .attrs({ role: "status" })
        .children(
          h.b
            .class("block")
            .children("Copy this token now. It won't be shown again."),
          h.code(model.tokens.created)
        ),
    h.form
      .class("mb-5 flex items-end gap-2")
      .attrs({ "aria-label": "Create a token" })
      .on("submit", AppMessage.SubmittedToken())
      .children(
        h.label.class("field m-0 flex-1").children(
          h.span("name"),
          h.input
            .attrs({ name: "name", placeholder: "e.g. claude on my laptop" })
            .disabled(disabled)
            .value(model.tokens.name)
            .on("input", ({ value }) => AppMessage.ChangedTokenName({ value }))
        ),
        h.button
          .class("btn primary")
          .attrs({ type: "submit" })
          .disabled(disabled || model.tokens.name.trim().length === 0)
          .children("Create token")
      ),
    model.tokens.error !== null &&
      h.p.class("alert").attrs({ role: "alert" }).children(model.tokens.error),
    !model.tokens.loaded && h.p.class("note").children("Loading tokens…"),
    model.tokens.loaded &&
      model.tokens.list.length === 0 &&
      h.p.class("note").children("No tokens yet."),
    model.tokens.list.length > 0 &&
      h.ul.class("tokens").children(
        ...model.tokens.list.map((token) =>
          h.li.key(token.id).children(
            h.b(token.name),
            h.span
              .class("muted")
              .children(
                `${token.start ?? "mbk_"}… · created ${ago(model.now, token.createdAt)} ago`
              ),
            h.button
              .class("btn sm ml-auto")
              .attrs({ type: "button" })
              .disabled(disabled)
              .on("click", AppMessage.ClickedRevokeToken({ id: token.id }))
              .children("Revoke")
          )
        )
      )
  );
};
