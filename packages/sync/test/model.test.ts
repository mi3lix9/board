import { expect, it } from "@effect/vitest";
import { Effect, Option, Schema } from "effect";

import { Author } from "../src/author.ts";
import { deliveryTargets, isOwnEvent } from "../src/echo.ts";
import {
  ExternalRef,
  formatExternalRef,
  parseExternalRef,
} from "../src/external-ref.ts";
import { InboundEvent } from "../src/inbound-event.ts";
import {
  escapeHtml,
  escapeSlack,
  markdownToSlack,
  markdownToTelegramHtml,
  unescapeHtml,
  unescapeSlack,
} from "../src/markdown.ts";
import { providerOfKey } from "../src/provider-name.ts";

const Key = Schema.Literals([
  "slack",
  "linear",
  "github",
  "telegram",
  "slack-acme",
]);

const Segment = Schema.NonEmptyString;

it.effect.prop(
  "an external reference survives its string form, colons and percents included",
  {
    channel: Segment,
    key: Key,
    message: Schema.optionalKey(Segment),
    thread: Schema.optionalKey(Segment),
  },
  ({ channel, key, message, thread }) =>
    Effect.gen(function* check() {
      const input = { channel, key, message, thread };
      const text = formatExternalRef(input);
      const parsed = yield* parseExternalRef(text);
      expect(parsed.key).toBe(key);
      expect(parsed.channel).toBe(channel);
      expect(parsed.thread).toBe(thread);
      expect(parsed.message).toBe(message);
      expect(Option.getOrUndefined(providerOfKey(key))).toBe(parsed.provider);
      expect(formatExternalRef(parsed)).toBe(text);
    })
);

it.effect("rejects references with unknown providers or no channel", () =>
  Effect.gen(function* check() {
    for (const bad of [
      "",
      "jira:X",
      "slack",
      "slack:",
      "slack:C1:::x",
      "slack:C1:t:m:extra",
    ]) {
      const failure = yield* Effect.flip(parseExternalRef(bad));
      expect(failure._tag).toBe("InvalidExternalRef");
      expect(failure.message).toMatch(/Fix: .*`/u);
    }

    const parsed = yield* parseExternalRef("slack:C0123:1727.1234");
    expect(parsed).toMatchObject({ channel: "C0123", thread: "1727.1234" });
  })
);

const ref = (
  key: "slack" | "linear" | "github" | "telegram",
  channel: string,
  thread?: string
) =>
  new ExternalRef({
    channel,
    key,
    provider: key,
    thread,
  });

const scope = (value: ExternalRef) =>
  `${value.key}|${value.channel}|${value.thread ?? ""}`;

const RefArb = Schema.Struct({
  channel: Schema.Literals(["a", "b", "c"]),
  key: Schema.Literals(["slack", "linear", "github", "telegram"]),
  thread: Schema.optional(Schema.Literals(["1", "2"])),
});

const toRef = (value: typeof RefArb.Type) =>
  ref(value.key, value.channel, value.thread);

it.prop(
  "a message is never sent back to its origin platform, nor twice to one target",
  {
    links: Schema.Array(RefArb),
    origin: Schema.Literals(["board", "slack", "linear", "github", "telegram"]),
    synced: Schema.Array(RefArb),
  },
  ({ links, origin, synced }) => {
    const targets = deliveryTargets({
      links: links.map(toRef),
      origin: origin === "board" ? "board" : { key: origin },
      syncedTo: synced.map(toRef),
    });

    const done = new Set(synced.map((value) => scope(toRef(value))));
    const unique = new Set(targets.map(scope));

    expect(unique.size).toBe(targets.length);

    for (const target of targets) {
      expect(target.key).not.toBe(origin);
      expect(done.has(scope(target))).toBe(false);
    }

    const expected = new Set(
      links
        .map(toRef)
        .filter((value) => value.key !== origin && !done.has(scope(value)))
        .map(scope)
    );

    expect(unique).toEqual(expected);
  }
);

it("a board message with nothing synced goes to every linked platform once", () => {
  const targets = deliveryTargets({
    links: [ref("slack", "C1"), ref("github", "a/b", "4"), ref("slack", "C1")],
    origin: "board",
    syncedTo: [],
  });

  expect(targets.map((target) => target.key)).toEqual(["slack", "github"]);
});

it("ignores inbound events authored by our own identities", () => {
  const event = new InboundEvent({
    author: new Author({ id: "U999", isBot: true, name: "board" }),
    channel: "C1",
    dedupeId: "e",
    key: "slack",
    kind: "message",
    messageId: "1",
    occurredAt: 0,
    provider: "slack",
    text: "hi",
  });

  expect(isOwnEvent(event, { authorIds: ["U999"] })).toBe(true);
  expect(isOwnEvent(event, { authorIds: ["U1"] })).toBe(false);
});

const allowedTags =
  /<\/?(?:b|i|s|code|pre|blockquote)>|<a href="[^"<>]*">|<\/a>/gu;

it.prop(
  "Telegram HTML never carries a tag we did not write, whatever the markdown",
  { markdown: Schema.String },
  ({ markdown }) => {
    const html = markdownToTelegramHtml(markdown);
    const stripped = html.replaceAll(allowedTags, "");
    expect(stripped).not.toMatch(/[<>]/u);
    expect(stripped).not.toContain('"');
  }
);

it.prop(
  "hostile text between markdown markers cannot inject tags or attributes",
  { inner: Schema.String },
  ({ inner }) => {
    const html = markdownToTelegramHtml(
      `**${inner}** [${inner}](https://x.test/${inner}) \`${inner}\``
    );

    expect(html.replaceAll(allowedTags, "")).not.toMatch(/[<>]/u);
  }
);

it.prop(
  "HTML and Slack escaping round-trip",
  { text: Schema.String },
  ({ text }) => {
    expect(unescapeHtml(escapeHtml(text))).toBe(text);
    expect(unescapeSlack(escapeSlack(text))).toBe(text);
  }
);

it("escapes a script tag and refuses non-http links", () => {
  expect(markdownToTelegramHtml("<script>alert(1)</script>")).toBe(
    "&lt;script&gt;alert(1)&lt;/script&gt;"
  );
  expect(markdownToTelegramHtml("[x](javascript:alert(1))")).toBe(
    "[x](javascript:alert(1))"
  );
  expect(markdownToTelegramHtml('[a](https://x.test/"onclick="y)')).toContain(
    "&quot;"
  );
  expect(markdownToSlack("<!channel> & <@U1>")).toBe(
    "&lt;!channel&gt; &amp; &lt;@U1&gt;"
  );
});

it("renders the Telegram subset: bold, italic, strike, code, quote, fence, link", () => {
  expect(
    markdownToTelegramHtml("**b** *i* ~~s~~ `c` [t](https://x.test)")
  ).toBe(
    '<b>b</b> <i>i</i> <s>s</s> <code>c</code> <a href="https://x.test">t</a>'
  );
  expect(markdownToTelegramHtml("> quoted\n```\n<x>\n```")).toBe(
    "<blockquote>quoted</blockquote>\n<pre>&lt;x&gt;</pre>"
  );
});
