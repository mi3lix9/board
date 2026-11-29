export interface Inline {
  readonly kind: "text" | "code" | "bold" | "italic" | "strike" | "link";
  readonly value: string;
  readonly children: readonly Inline[];
}

export interface Block {
  readonly kind: "line" | "quote" | "fence";
  readonly prefix: string;
  readonly inline: readonly Inline[];
  readonly value: string;
}

interface Step {
  readonly kind: Inline["kind"];
  readonly value: string;
  readonly inner: string;
  readonly next: number;
}

interface Marker {
  readonly open: string;
  readonly kind: "bold" | "italic" | "strike";
}

const node = (
  kind: Inline["kind"],
  value: string,
  children: readonly Inline[] = []
): Inline => ({ children, kind, value });

const safeHref = /^(?:https?:\/\/|mailto:)/iu;

const wordChar = /[\p{L}\p{N}]/u;

const markers: readonly Marker[] = [
  { kind: "bold", open: "**" },
  { kind: "bold", open: "__" },
  { kind: "strike", open: "~~" },
  { kind: "italic", open: "*" },
  { kind: "italic", open: "_" },
];

const opensAt = (marker: Marker, source: string, index: number): boolean => {
  const { open } = marker;
  const after = source.charAt(index + open.length);

  if (!source.startsWith(open, index)) {
    return false;
  }

  if (marker.kind !== "italic") {
    return true;
  }

  const before = index === 0 ? "" : source.charAt(index - 1);

  return (
    after !== "" &&
    after !== " " &&
    after !== open &&
    (open === "*" || !wordChar.test(before))
  );
};

const markerAt = (source: string, index: number): Step | undefined => {
  for (const marker of markers) {
    if (opensAt(marker, source, index)) {
      const start = index + marker.open.length;
      const end = source.indexOf(marker.open, start);

      if (end > start) {
        return {
          inner: source.slice(start, end),
          kind: marker.kind,
          next: end + marker.open.length,
          value: "",
        };
      }
    }
  }

  return undefined;
};

const codeAt = (source: string, index: number): Step | undefined => {
  const end = source.indexOf("`", index + 1);

  return source.charAt(index) === "`" && end > index + 1
    ? {
        inner: "",
        kind: "code",
        next: end + 1,
        value: source.slice(index + 1, end),
      }
    : undefined;
};

const linkAt = (source: string, index: number): Step | undefined => {
  const close = source.indexOf("](", index + 1);
  const end = close === -1 ? -1 : source.indexOf(")", close + 2);
  const href = source.slice(close + 2, end).trim();

  return source.charAt(index) === "[" &&
    close > index + 1 &&
    end > close + 2 &&
    safeHref.test(href)
    ? {
        inner: source.slice(index + 1, close),
        kind: "link",
        next: end + 1,
        value: href,
      }
    : undefined;
};

const parseInline = (source: string): readonly Inline[] => {
  const out: Inline[] = [];
  let text = "";
  let index = 0;

  while (index < source.length) {
    const step =
      codeAt(source, index) ?? markerAt(source, index) ?? linkAt(source, index);

    if (step === undefined) {
      text += source.charAt(index);
      index += 1;
    } else {
      if (text !== "") {
        out.push(node("text", text));
        text = "";
      }

      out.push(node(step.kind, step.value, parseInline(step.inner)));
      index = step.next;
    }
  }

  if (text !== "") {
    out.push(node("text", text));
  }

  return out;
};

const heading = /^#{1,6}\s+(?<text>.*)$/u;

const bullet = /^(?<indent>\s*)[-*+]\s+(?<text>.*)$/u;

const ordered = /^(?<indent>\s*)(?<number>\d+)[.)]\s+(?<text>.*)$/u;

const block = (
  kind: Block["kind"],
  inline: readonly Inline[],
  prefix = "",
  value = ""
): Block => ({ inline, kind, prefix, value });

const lineBlock = (line: string): Block => {
  const head = heading.exec(line)?.groups;
  const item = bullet.exec(line)?.groups;
  const numbered = ordered.exec(line)?.groups;

  if (head?.text !== undefined) {
    return block("line", [node("bold", "", parseInline(head.text))]);
  }

  if (item?.text !== undefined) {
    return block("line", parseInline(item.text), `${item.indent ?? ""}• `);
  }

  if (numbered?.text !== undefined) {
    return block(
      "line",
      parseInline(numbered.text),
      `${numbered.indent ?? ""}${numbered.number ?? ""}. `
    );
  }

  return line.startsWith(">")
    ? block("quote", parseInline(line.replace(/^>\s?/u, "")))
    : block("line", parseInline(line));
};

export const parseMarkdown = (markdown: string): readonly Block[] => {
  const blocks: Block[] = [];
  let fence: string[] | undefined;

  for (const line of markdown.replaceAll("\r\n", "\n").split("\n")) {
    if (line.trimStart().startsWith("```")) {
      if (fence !== undefined) {
        blocks.push(block("fence", [], "", fence.join("\n")));
      }

      fence = fence === undefined ? [] : undefined;
    } else if (fence === undefined) {
      blocks.push(lineBlock(line));
    } else {
      fence.push(line);
    }
  }

  if (fence !== undefined) {
    blocks.push(block("fence", [], "", fence.join("\n")));
  }

  return blocks;
};

export const escapeSlack = (value: string): string =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");

export const unescapeSlack = (value: string): string =>
  value
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");

export const escapeHtml = (value: string): string =>
  escapeSlack(value).replaceAll('"', "&quot;");

export const unescapeHtml = (value: string): string =>
  unescapeSlack(value.replaceAll("&quot;", '"'));

interface Dialect {
  readonly text: (value: string) => string;
  readonly code: (value: string) => string;
  readonly bold: (inner: string) => string;
  readonly italic: (inner: string) => string;
  readonly strike: (inner: string) => string;
  readonly link: (href: string, inner: string) => string;
  readonly quote: (inner: string) => string;
  readonly fence: (value: string) => string;
}

const slack: Dialect = {
  bold: (inner) => `*${inner}*`,
  code: (value) => `\`${escapeSlack(value)}\``,
  fence: (value) => `\`\`\`\n${escapeSlack(value)}\n\`\`\``,
  italic: (inner) => `_${inner}_`,
  link: (href, inner) =>
    `<${escapeSlack(href).replaceAll("|", "%7C")}|${inner}>`,
  quote: (inner) => `> ${inner}`,
  strike: (inner) => `~${inner}~`,
  text: escapeSlack,
};

const telegram: Dialect = {
  bold: (inner) => `<b>${inner}</b>`,
  code: (value) => `<code>${escapeHtml(value)}</code>`,
  fence: (value) => `<pre>${escapeHtml(value)}</pre>`,
  italic: (inner) => `<i>${inner}</i>`,
  link: (href, inner) => `<a href="${escapeHtml(href)}">${inner}</a>`,
  quote: (inner) => `<blockquote>${inner}</blockquote>`,
  strike: (inner) => `<s>${inner}</s>`,
  text: escapeHtml,
};

const renderInline = (dialect: Dialect, nodes: readonly Inline[]): string =>
  nodes
    .map((item) => {
      const inner = renderInline(dialect, item.children);

      if (item.kind === "text") {
        return dialect.text(item.value);
      }

      if (item.kind === "code") {
        return dialect.code(item.value);
      }

      if (item.kind === "bold") {
        return dialect.bold(inner);
      }

      if (item.kind === "italic") {
        return dialect.italic(inner);
      }

      return item.kind === "strike"
        ? dialect.strike(inner)
        : dialect.link(item.value, inner);
    })
    .join("");

const render = (dialect: Dialect, markdown: string): string =>
  parseMarkdown(markdown)
    .map((item) => {
      if (item.kind === "fence") {
        return dialect.fence(item.value);
      }

      const inner = renderInline(dialect, item.inline);

      return item.kind === "quote"
        ? dialect.quote(inner)
        : `${item.prefix}${inner}`;
    })
    .join("\n");

export const markdownToSlack = (markdown: string): string =>
  render(slack, markdown);

export const markdownToTelegramHtml = (markdown: string): string =>
  render(telegram, markdown);

export const slackToMarkdown = (text: string): string =>
  unescapeSlack(
    text
      .replaceAll(
        /<(?<url>https?:\/\/[^|>\s]+)\|(?<label>[^>]+)>/gu,
        "[$<label>]($<url>)"
      )
      .replaceAll(/<(?<url>https?:\/\/[^>\s]+)>/gu, "$<url>")
      .replaceAll(/<@[A-Z0-9]+\|(?<name>[^>]+)>/gu, "@$<name>")
      .replaceAll(/<@(?<id>[A-Z0-9]+)>/gu, "@$<id>")
      .replaceAll(/<#[A-Z0-9]+\|(?<name>[^>]+)>/gu, "#$<name>")
      .replaceAll(/(?<![\w*])\*(?<text>[^*\n]+)\*(?![\w*])/gu, "**$<text>**")
      .replaceAll(/(?<![\w~])~(?<text>[^~\n]+)~(?![\w~])/gu, "~~$<text>~~")
  );
