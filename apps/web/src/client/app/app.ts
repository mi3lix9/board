import { Command, Component, Head, Router, Subscription } from "@effect/ui";
import { Html, HtmlCommand, HtmlHead, HtmlSubscription } from "@effect/ui/html";
import { isBookkeeping } from "@mighty-board/board";
import type { BoardEvent } from "@mighty-board/board";
import {
  Clock,
  Effect,
  Layer,
  Redacted,
  Schedule,
  Schema,
  Stream,
} from "effect";
import { constNull } from "effect/Function";

import { safeNext } from "#lib/safe-next";

import { needsYou } from "../../domain/board-selectors.ts";
import { applyEvents, emptyView } from "../../domain/board-view.ts";
import { view } from "../../features/shell.ts";
import { routeIs, AppRoute, threadOf, withThread } from "../../routes.ts";
import type { AppRouteValue } from "../../routes.ts";
import { liveMessages } from "../live.ts";
import {
  CreateToken,
  LoadMe,
  LoadPlatforms,
  LoadTokens,
  RevokeToken,
  RunBoardAction,
  SignIn,
  StartPlatformSignIn,
  WaitBeforeDismissal,
} from "./commands.ts";
import { meOf, rowThreads } from "./derive.ts";
import {
  AppMessage,
  AppModelSchema,
  AppProps,
  BoardAction,
  ThemeSchema,
} from "./model.ts";
import type { AppModel, BoardActionValue, Notice, Theme } from "./model.ts";
import { composerRef } from "./refs.ts";

const recentLimit = 200;

const AppDef = Html.component({
  message: AppMessage,
  model: AppModelSchema,
  name: "App",
  props: AppProps,
  restore: (model) => ({
    ...model,
    signIn: {
      ...model.signIn,
      password: "",
      platform: null,
      submitting: false,
    },
  }),
});

const ApplyTheme = Command.make(
  "ApplyTheme",
  { args: { theme: ThemeSchema } },
  ({ theme }) =>
    Effect.sync(() => {
      const root = document.documentElement;

      if (theme === "system") {
        delete root.dataset.theme;
      } else {
        root.dataset.theme = theme;
      }

      try {
        localStorage.setItem("mighty-board.theme", theme);
      } catch {
        return Component.noop;
      }

      return Component.noop;
    })
);

const LeaveTo = Command.make(
  "LeaveTo",
  { args: { to: Schema.String } },
  ({ to }) =>
    Effect.sync(() => {
      window.location.assign(to);

      return Component.noop;
    })
);

const navigate = (route: AppRouteValue) =>
  Router.push(AppRoute, route).pipe(Command.asNoop);

const signInDestination = (route: AppRouteValue): string | null =>
  AppRoute.match(route, {
    Activity: constNull,
    Channel: constNull,
    Channels: constNull,
    Home: constNull,
    Needs: constNull,
    NotFound: constNull,
    SignIn: (current) => safeNext(current.search.next),
    Tasks: constNull,
    Tokens: constNull,
  });

const leasesFrom = (
  model: AppModel,
  events: readonly BoardEvent[]
): AppModel["leases"] => {
  const next = { ...model.leases };

  for (const event of events) {
    if (event.type === "task.claimed" || event.type === "task.renewed") {
      next[event.message] = { from: event.at, until: event.until };
    }
  }

  return next;
};

const notice = (model: AppModel, text: string, tone: Notice["tone"]) => {
  const id = model.noticeSerial + 1;

  return {
    id,
    notices: [...model.notices, { id, text, tone }].slice(-4),
    serial: id,
  };
};

const describeFailure = (code: string, message: string): string => {
  if (code === "claim_lost") {
    return `Claim lost. ${message}`;
  }

  if (code === "task_claimed") {
    return `Someone else holds this task. ${message}`;
  }

  return message;
};

const reasonAction = (
  kind: "fail" | "block" | "cancel",
  id: string,
  reason: string
) => {
  if (kind === "fail") {
    return BoardAction.Fail({ id, reason });
  }

  return kind === "block"
    ? BoardAction.Block({ id, reason })
    : BoardAction.Cancel({ id, reason });
};

const composerAction = (key: string, text: string) => {
  const [kind, target] = [
    key.slice(0, key.indexOf(":")),
    key.slice(key.indexOf(":") + 1),
  ];

  const asTask = text.startsWith("/task ");
  const body = asTask ? text.slice(6).trim() : text.trim();

  if (body.length === 0) {
    return null;
  }

  if (kind === "thread") {
    return BoardAction.Reply({ text: body, to: target });
  }

  if (kind === "task") {
    return BoardAction.CreateTask({ channel: target, text: body });
  }

  return asTask
    ? BoardAction.CreateTask({ channel: target, text: body })
    : BoardAction.Post({ channel: target, text: body });
};

const reasonKeys = new Map<string, "fail" | "block">([
  ["b", "block"],
  ["f", "fail"],
]);

const goKeys = new Map<string, AppRouteValue>([
  ["a", AppRoute.Activity({ search: {} })],
  ["c", AppRoute.Channels({ search: {} })],
  ["n", AppRoute.Needs({ search: {} })],
  ["t", AppRoute.Tasks({ search: {} })],
]);

const keyActions = (
  model: AppModel,
  key: string
): BoardActionValue | "fail" | "block" | null => {
  const id = threadOf(model.route);
  const task = id === undefined ? undefined : model.view.tasks[id];

  if (id === undefined || task === undefined) {
    return null;
  }

  if (key === "c") {
    return BoardAction.Complete({ id });
  }

  if (key === "r") {
    return BoardAction.Release({ id });
  }

  if (key === "u") {
    return BoardAction.Unblock({ id });
  }

  return reasonKeys.get(key) ?? null;
};

const pressedEscape = AppDef.update("PressedKey", ($) => {
  const { model } = $;

  if (model.dialog !== null || model.help) {
    return $.evolve({ dialog: null, help: false, pending: null });
  }

  return threadOf(model.route) === undefined
    ? $.evolve({ pending: null })
    : $.evolve({ pending: null }).run(navigate(withThread(model.route)));
});

const pressedAfterPrefix = AppDef.update("PressedKey", ($, { key }) => {
  const { model } = $;

  if (model.pending === "g") {
    const target = goKeys.get(key);

    return target === undefined
      ? $.evolve({ pending: null })
      : $.evolve({ pending: null }).run(navigate(target));
  }

  if (model.pending === "x") {
    const action = keyActions(model, key);
    const id = threadOf(model.route);

    if (action === null || id === undefined) {
      return $.evolve({ pending: null });
    }

    return action === "fail" || action === "block"
      ? $.evolve({
          dialog: { id, kind: action, reason: "" },
          pending: null,
        })
      : $.evolve({ pending: null }).run(RunBoardAction.make({ action }));
  }

  return $.evolve({ pending: null });
});

const focusAfter = (key: string, at: number, count: number): number | null => {
  if (key === "j") {
    return Math.min(at + 1, Math.max(0, count - 1));
  }

  if (key === "k") {
    return Math.max(0, at - 1);
  }

  return key === "." ? 0 : null;
};

const pressedPlain = AppDef.update("PressedKey", ($, { key }) => {
  const { model } = $;

  if (key === "g" || key === "x") {
    return $.evolve({ pending: key });
  }

  const rows = rowThreads(model);
  const at = Math.min(model.focus, Math.max(0, rows.length - 1));

  if (key === "?") {
    return $.evolve({ help: !model.help });
  }

  const focus = focusAfter(key, at, rows.length);

  if (focus !== null) {
    return $.evolve({ focus });
  }

  if (key === "Enter") {
    const id = rows[at];

    return id === undefined
      ? model
      : $.run(navigate(withThread(model.route, id)));
  }

  if (key === "r" || key === "c") {
    return $.run(HtmlCommand.focus(composerRef, () => Component.noop));
  }

  if (key === "e") {
    const id = threadOf(model.route);

    return id === undefined
      ? model
      : $.run(
          RunBoardAction.make({
            action: BoardAction.React({ emoji: "👀", id, remove: false }),
          })
        );
  }

  return model;
});

export const AppNoDeps = AppDef.make({
  head: ({ model }) => {
    const waiting = needsYou(model.view, meOf(model)).length;

    return [
      Head.title(waiting > 0 ? `(${waiting}) mighty-board` : "mighty-board"),
      HtmlHead.lang("en"),
    ];
  },
  init: ($) => {
    const model: AppModel = {
      catchUp: null,
      connection: "connecting",
      dialog: null,
      drafts: {},
      focus: 0,
      goodServiceOpen: false,
      help: false,
      lease: 900,
      leases: {},
      loadedHead: null,
      me: null,
      mode: $.props.mode,
      noticeSerial: 0,
      notices: [],
      now: $.props.now,
      pending: null,
      platforms: null,
      recent: [],
      route: $.props.route,
      signIn: {
        creating: false,
        email: "",
        error: null,
        name: "",
        password: "",
        platform: null,
        submitting: false,
      },
      theme: $.props.theme,
      tokens: { created: null, error: null, list: [], loaded: false, name: "" },
      view: emptyView,
    };

    if (routeIs($.props.route, "Tokens")) {
      return $.set(model).run(LoadMe.make({})).run(LoadTokens.make({}));
    }

    return routeIs($.props.route, "SignIn")
      ? $.set(model).run(LoadMe.make({})).run(LoadPlatforms.make({}))
      : $.set(model).run(LoadMe.make({}));
  },
  subscriptions: ({ model }) => [
    Router.subscription(AppRoute, model.route, (route) =>
      AppMessage.ChangedRoute({ route })
    ),
    Subscription.make("board-live", liveMessages(0n)),
    Subscription.make(
      "clock",
      Stream.fromSchedule(Schedule.spaced("1 second")).pipe(
        Stream.mapEffect(() => Clock.currentTimeMillis),
        Stream.map((now) => AppMessage.Ticked({ now }))
      )
    ),
    HtmlSubscription.onDocument("keydown", (payload) =>
      payload.composing || payload.defaultPrevented
        ? undefined
        : AppMessage.PressedKey({
            editable: payload.editable,
            key: payload.key,
            modified: payload.ctrl || payload.meta || payload.alt,
          })
    ),
  ],
  update: {
    ChangedConnection: ($, { status }) =>
      $.evolve({
        catchUp:
          $.model.connection !== "live" &&
          $.model.loadedHead !== null &&
          status === "live"
            ? 0
            : $.model.catchUp,
        connection: status,
      }),
    ChangedLease: ($, { value }) => {
      const seconds = Number(value);

      return Number.isFinite(seconds)
        ? $.evolve({ lease: Math.min(3600, Math.max(30, seconds)) })
        : $.model;
    },
    ChangedRoute: ($, { route }) => {
      if (routeIs(route, "Tokens") && !$.model.tokens.loaded) {
        return $.evolve({ catchUp: null, focus: 0, route }).run(
          LoadTokens.make({})
        );
      }

      const moved = $.evolve({
        focus: routeIs($.model.route, route._tag) ? $.model.focus : 0,
        route,
      });

      return routeIs(route, "SignIn") && $.model.platforms === null
        ? moved.run(LoadPlatforms.make({}))
        : moved;
    },
    ChangedSignInEmail: ($, { value }) =>
      $.evolve({ signIn: { ...$.model.signIn, email: value } }),
    ChangedSignInName: ($, { value }) =>
      $.evolve({ signIn: { ...$.model.signIn, name: value } }),
    ClickedSignUpToggle: ($) =>
      $.evolve({
        signIn: {
          ...$.model.signIn,
          creating: !$.model.signIn.creating,
          error: null,
        },
      }),
    ChangedSignInPassword: ($, { value }) =>
      $.evolve({ signIn: { ...$.model.signIn, password: value } }),
    ChangedTokenName: ($, { value }) =>
      $.evolve({ tokens: { ...$.model.tokens, name: value } }),
    ClickedAction: ($, { action }) =>
      $.model.mode === "remote" && $.model.me === null
        ? $.model
        : $.run(RunBoardAction.make({ action })),
    ClickedPlatform: ($, { id }) =>
      $.model.signIn.submitting || $.model.signIn.platform !== null
        ? $.model
        : $.evolve({
            signIn: { ...$.model.signIn, error: null, platform: id },
          }).run(
            StartPlatformSignIn.make({
              next: signInDestination($.model.route),
              providerId: id,
            })
          ),
    ClickedCloseDialog: ($) => $.evolve({ dialog: null }),
    ClickedCloseHelp: ($) => $.evolve({ help: false }),
    ClickedDismissNotice: ($, { id }) =>
      $.evolve({ notices: (list) => list.filter((item) => item.id !== id) }),
    ClickedReason: ($, { id, kind }) =>
      $.evolve({ dialog: { id, kind, reason: "" } }),
    ClickedRetryLive: ($) => $.evolve({ connection: "reconnecting" }),
    ClickedRevokeToken: ($, { id }) => $.run(RevokeToken.make({ id })),
    ClickedTheme: ($, { theme }: { readonly theme: Theme }) =>
      $.evolve({ theme }).run(ApplyTheme.make({ theme })),
    CompletedDismissal: ($, { id }) =>
      $.evolve({ notices: (list) => list.filter((item) => item.id !== id) }),
    CompletedNavigation: ($) => $.model,
    FailedBoardAction: ($, { code, message }) => {
      if (code === "unauthenticated" && $.model.mode === "remote") {
        return routeIs($.model.route, "SignIn")
          ? $.model
          : $.run(navigate(AppRoute.SignIn({ search: {} })));
      }

      const next = notice($.model, describeFailure(code, message), "error");

      return $.evolve({ noticeSerial: next.serial, notices: next.notices }).run(
        WaitBeforeDismissal.make({ id: next.id })
      );
    },
    FailedSignIn: ($, { message }) =>
      $.evolve({
        signIn: {
          ...$.model.signIn,
          error: message,
          platform: null,
          submitting: false,
        },
      }),
    FailedTokens: ($, { message }) =>
      $.evolve({ tokens: { ...$.model.tokens, error: message, loaded: true } }),
    LeavingForPlatform: ($, { url }) => $.run(LeaveTo.make({ to: url })),
    LoadedMe: ($, { actor }) => $.evolve({ me: actor }),
    LoadedPlatforms: ($, { platforms }) => $.evolve({ platforms }),
    LoadedTokens: ($, { list }) =>
      $.evolve({
        tokens: { ...$.model.tokens, error: null, list, loaded: true },
      }),
    PressedKey: ($, { editable, key, modified }) => {
      if (key === "Escape") {
        return $.combine(pressedEscape);
      }

      if (editable || modified || $.model.dialog !== null) {
        return $.model;
      }

      return $.model.pending === null
        ? $.combine(pressedPlain)
        : $.combine(pressedAfterPrefix);
    },
    ReceivedEvents: ($, { events }) => {
      const { model } = $;
      const folded = applyEvents(model.view, events);

      const visible = events.filter(
        (event) => !isBookkeeping(event) && event.seq > model.view.head
      );

      const latest = Math.max(model.now, ...events.map((event) => event.at));

      return $.evolve({
        catchUp: model.catchUp === null ? null : model.catchUp + visible.length,
        leases: leasesFrom(model, events),
        loadedHead: model.loadedHead ?? folded.head,
        now: latest,
        recent: [...visible.toReversed(), ...model.recent].slice(
          0,
          recentLimit
        ),
        view: folded,
      });
    },
    RequestedCloseDialog: ($) => $.evolve({ dialog: null }),
    RequestedCloseHelp: ($) => $.evolve({ help: false }),
    SubmittedComposer: ($, { key }) => {
      const text = $.model.drafts[key] ?? "";
      const action = composerAction(key, text);

      return action === null
        ? $.model
        : $.evolve({ drafts: { ...$.model.drafts, [key]: "" } }).run(
            RunBoardAction.make({ action })
          );
    },
    SubmittedReason: ($) => {
      const { dialog } = $.model;

      if (dialog === null || dialog.reason.trim().length === 0) {
        return $.model;
      }

      return $.evolve({ dialog: null }).run(
        RunBoardAction.make({
          action: reasonAction(dialog.kind, dialog.id, dialog.reason.trim()),
        })
      );
    },
    SubmittedSignIn: ($) =>
      $.model.signIn.submitting || $.model.signIn.platform !== null
        ? $.model
        : $.evolve({
            signIn: { ...$.model.signIn, error: null, submitting: true },
          }).run(
            SignIn.make({
              create: $.model.signIn.creating,
              email: $.model.signIn.email,
              name: $.model.signIn.name,
              password: Redacted.make($.model.signIn.password),
            })
          ),
    SubmittedToken: ($) =>
      $.model.tokens.name.trim().length === 0
        ? $.model
        : $.evolve({
            tokens: { ...$.model.tokens, created: null, name: "" },
          }).run(CreateToken.make({ name: $.model.tokens.name.trim() })),
    SucceededBoardAction: ($, { label }) => {
      if (label.length === 0) {
        return $.model;
      }

      const next = notice($.model, label, "ok");

      return $.evolve({ noticeSerial: next.serial, notices: next.notices }).run(
        WaitBeforeDismissal.make({ id: next.id })
      );
    },
    SucceededCreateToken: ($, { secret }) =>
      $.evolve({ tokens: { ...$.model.tokens, created: secret } }).run(
        LoadTokens.make({})
      ),
    SucceededSignIn: ($, { actor }) => {
      const next = signInDestination($.model.route);

      return $.evolve({
        me: actor,
        signIn: { ...$.model.signIn, password: "", submitting: false },
      }).run(
        next === null
          ? navigate(AppRoute.Needs({ search: {} }))
          : LeaveTo.make({ to: next })
      );
    },
    Ticked: ($, { now }) => $.evolve({ now }),
    ToggledGoodService: ($, { open }) => $.evolve({ goodServiceOpen: open }),
    UpdatedDraft: ($, { key, text }) =>
      $.evolve({ drafts: { ...$.model.drafts, [key]: text } }),
    UpdatedReason: ($, { reason }) =>
      $.evolve({
        dialog: $.model.dialog === null ? null : { ...$.model.dialog, reason },
      }),
  },
  view,
});

export const App = AppNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      RunBoardAction.layer,
      LoadMe.layer,
      SignIn.layer,
      LoadPlatforms.layer,
      StartPlatformSignIn.layer,
      LoadTokens.layer,
      CreateToken.layer,
      RevokeToken.layer
    )
  )
);
