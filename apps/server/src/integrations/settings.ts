import { githubConfig, makeGitHub } from "@mighty-board/sync/github";
import { linearConfig, makeLinear } from "@mighty-board/sync/linear";
import type { Provider } from "@mighty-board/sync/provider";
import type { ProviderName } from "@mighty-board/sync/provider-name";
import { makeSlack, slackConfig } from "@mighty-board/sync/slack";
import { makeTelegram, telegramConfig } from "@mighty-board/sync/telegram";
import type { TelegramConfig } from "@mighty-board/sync/telegram";
import { Config, Duration, Effect, Option, Schema } from "effect";

export interface ConfiguredLink {
  readonly channel: string;
  readonly external: string;
  readonly provider: string;
}

export interface IntegrationSettings {
  readonly deliveryBackoff: Duration.Input;
  readonly deliveryRetries: number;
  readonly links: readonly ConfiguredLink[];
  readonly providers: readonly Provider[];
  readonly publicUrl: string;
  readonly telegram: TelegramConfig | undefined;
  readonly webhookBackoff: Duration.Input;
  readonly webhookRetries: number;
}

export class InvalidChannelMap extends Schema.TaggedError<
  InvalidChannelMap,
  { readonly brand: unique symbol }
>()("InvalidChannelMap", {
  entry: Schema.String,
  variable: Schema.String,
}) {
  override get message() {
    return `${this.variable} has the entry "${this.entry}", which is not "<platform id>:<board channel>". The server cannot tell which platform thing it should link. Fix: write entries as \`C0123:errors-www\`, separated by commas.`;
  }
}

const DEFAULT_DELIVERY_BACKOFF = Duration.millis(500);

const DEFAULT_WEBHOOK_BACKOFF = Duration.seconds(1);

const DEFAULT_RETRIES = 4;

const channelMap = (variable: string) =>
  Config.String(variable).pipe(Config.withDefault(""));

const parseMap = (
  variable: string,
  key: string,
  raw: string
): Effect.Effect<readonly ConfiguredLink[], InvalidChannelMap> =>
  Effect.forEach(
    raw
      .split(",")
      .map((entry) => entry.trim())
      .filter((entry) => entry !== ""),
    (entry) => {
      const split = entry.lastIndexOf(":");
      const external = entry.slice(0, split).trim();
      const channel = entry.slice(split + 1).trim();

      return split < 1 || channel === ""
        ? Effect.fail(new InvalidChannelMap({ entry, variable }))
        : Effect.succeed({ channel, external, provider: key });
    }
  );

const unconfigured = (name: ProviderName) =>
  Effect.logInfo(`integration ${name} is not configured and stays off`);

const optional = <A, E>(
  name: ProviderName,
  read: Effect.Effect<A, E>
): Effect.Effect<Option.Option<A>> =>
  read.pipe(
    Effect.matchEffect({
      onFailure: () => unconfigured(name).pipe(Effect.as(Option.none<A>())),
      onSuccess: (value) => Effect.succeedSome(value),
    })
  );

export const integrationSettings = (publicUrl: string) =>
  Effect.gen(function* readIntegrationSettings() {
    const slack = Option.getOrUndefined(yield* optional("slack", slackConfig));

    const linear = Option.getOrUndefined(
      yield* optional("linear", linearConfig)
    );

    const github = Option.getOrUndefined(
      yield* optional("github", githubConfig)
    );

    const telegram = Option.getOrUndefined(
      yield* optional("telegram", telegramConfig)
    );

    const providers: Provider[] = [
      ...(slack === undefined ? [] : [makeSlack(slack)]),
      ...(linear === undefined ? [] : [makeLinear(linear)]),
      ...(github === undefined ? [] : [makeGitHub(github)]),
      ...(telegram === undefined ? [] : [makeTelegram(telegram)]),
    ];

    const entries = [
      ["SLACK_CHANNEL_MAP", slack?.key],
      ["LINEAR_CHANNEL_MAP", linear?.key],
      ["GITHUB_CHANNEL_MAP", github?.key],
      ["TELEGRAM_CHANNEL_MAP", telegram?.key],
    ] as const;

    // oxlint-disable-next-line unicorn/no-array-method-this-argument -- `Effect.forEach` is not `Array#forEach`; its second argument is the effectful mapper.
    const links = (yield* Effect.forEach(entries, ([variable, key]) =>
      key === undefined
        ? Effect.succeed([])
        : channelMap(variable).pipe(
            Effect.flatMap((raw) => parseMap(variable, key, raw))
          )
    )).flat();

    return {
      deliveryBackoff: DEFAULT_DELIVERY_BACKOFF,
      deliveryRetries: DEFAULT_RETRIES,
      links,
      providers,
      publicUrl,
      telegram,
      webhookBackoff: DEFAULT_WEBHOOK_BACKOFF,
      webhookRetries: DEFAULT_RETRIES,
    } satisfies IntegrationSettings;
  });

export const noIntegrations = (publicUrl: string): IntegrationSettings => ({
  deliveryBackoff: DEFAULT_DELIVERY_BACKOFF,
  deliveryRetries: DEFAULT_RETRIES,
  links: [],
  providers: [],
  publicUrl,
  telegram: undefined,
  webhookBackoff: DEFAULT_WEBHOOK_BACKOFF,
  webhookRetries: DEFAULT_RETRIES,
});
