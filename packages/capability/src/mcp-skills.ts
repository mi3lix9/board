import { Data, Effect, Option, Order, Predicate, Result, Schema } from "effect";
import { McpSchema } from "effect/ai";
import { Digest } from "effect/crypto";
import { Base64, Yaml } from "effect/encoding";
import { Mime } from "effect/http";

export const SKILLS_EXTENSION_ID = "io.modelcontextprotocol/skills";

export const DIRECTORY_MIME_TYPE = "inode/directory";

const MAX_FILES_PER_SKILL = 512;

const MAX_BYTES_PER_SKILL = 16 * 1024 * 1024;

export interface McpSkill {
  readonly uri: string;
  readonly files: Readonly<Record<string, string | Uint8Array>>;
}

export interface McpDirectoryChild {
  readonly uri: string;
  readonly name: string;
  readonly description?: string;
  readonly mimeType: string;
  readonly size?: number;
}

export interface McpSkillFile {
  readonly resource: McpDirectoryChild;
  readonly bytes: Uint8Array;
  readonly text: string | undefined;
}

export interface McpSkillManifestEntry {
  readonly uri: string;
  readonly frontmatter: McpSchema.SkillFrontmatter;
  readonly resources: readonly {
    readonly uri: string;
    readonly digest: string;
    readonly size: number;
  }[];
}

export interface CompiledSkill {
  readonly entry: McpSkillManifestEntry;
  readonly files: readonly McpSkillFile[];
  readonly directories: ReadonlyMap<string, readonly McpDirectoryChild[]>;
}

export class McpSkillInvalid extends Data.TaggedError("McpSkillInvalid")<{
  readonly uri: string;
  readonly reason: string;
}> {
  override get message() {
    return `Skill ${this.uri} is invalid: ${this.reason}. Fix: give \`toMcpServer\` a skill whose URI is \`<scheme>://<name>\` and whose files include a \`SKILL.md\` with Agent Skills frontmatter.`;
  }
}

const TEXTUAL_APPLICATION_TYPES: ReadonlySet<string> = new Set([
  "application/json",
  "application/yaml",
  "image/svg+xml",
]);

const mimeTypeFor = (path: string): string =>
  /\.ts$/iu.test(path)
    ? "text/x-typescript"
    : Option.getOrElse(Mime.getType(path), () => "application/octet-stream");

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

const encoder = new TextEncoder();

const decodeText = (
  mimeType: string,
  content: Uint8Array
): string | undefined => {
  if (
    !mimeType.startsWith("text/") &&
    !TEXTUAL_APPLICATION_TYPES.has(mimeType)
  ) {
    return undefined;
  }

  const decoded = Result.try(() => utf8.decode(content));

  return Result.isSuccess(decoded) ? decoded.success : undefined;
};

const isSafeRelativePath = (path: string): boolean =>
  path !== "" &&
  !path.includes("\\") &&
  path
    .split("/")
    .every((segment) => segment !== "" && segment !== "." && segment !== "..");

const FRONTMATTER =
  /^\uFEFF?---\r?\n(?<block>[\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/u;

// oxlint-disable-next-line anti-slop/no-unknown-returns -- YAML is an untyped boundary; the result is decoded by `McpSchema.SkillFrontmatter` before use.
const parseFrontmatter = (markdown: string): unknown => {
  const block = FRONTMATTER.exec(markdown)?.groups?.block;

  if (block === undefined) {
    return undefined;
  }

  const parsed = Result.try(() => Yaml.parse(block));

  return Result.isSuccess(parsed) && Predicate.isObject(parsed.success)
    ? parsed.success
    : undefined;
};

const decodeFrontmatter = Schema.decodeUnknownEffect(
  McpSchema.SkillFrontmatter
);

export const skillEntryUri = (uri: string) =>
  uri.endsWith("/SKILL.md") ? uri : `${uri.replace(/\/+$/u, "")}/SKILL.md`;

export const compileSkill = (skill: McpSkill) =>
  Effect.gen(function* compile() {
    const uri = skillEntryUri(skill.uri);
    const fail = (reason: string) => new McpSkillInvalid({ reason, uri });
    const schemeEnd = uri.indexOf("://");

    if (schemeEnd <= 0) {
      return yield* fail("the URI needs a scheme such as `skill://`");
    }

    const scheme = uri.slice(0, schemeEnd + 3);
    const skillPath = uri.slice(scheme.length, -"/SKILL.md".length);

    if (!isSafeRelativePath(skillPath)) {
      return yield* fail("the skill path has an empty, `.` or `..` segment");
    }

    const name = skillPath.split("/").at(-1) ?? skillPath;

    const sources = Object.entries(skill.files).map(([path, content]) => ({
      content: Predicate.isString(content) ? encoder.encode(content) : content,
      path,
    }));

    if (sources.length > MAX_FILES_PER_SKILL) {
      return yield* fail(
        `it has ${sources.length} files and the limit is ${MAX_FILES_PER_SKILL}`
      );
    }

    const totalBytes = sources.reduce(
      (sum, file) => sum + file.content.byteLength,
      0
    );

    if (totalBytes > MAX_BYTES_PER_SKILL) {
      return yield* fail(
        `it has ${totalBytes} bytes and the limit is ${MAX_BYTES_PER_SKILL}`
      );
    }

    for (const file of sources) {
      if (!isSafeRelativePath(file.path)) {
        return yield* fail(`the file path "${file.path}" escapes the skill`);
      }
    }

    const skillMd = sources.find((file) => file.path === "SKILL.md");

    if (skillMd === undefined) {
      return yield* fail("`SKILL.md` is missing");
    }

    const parsedFrontmatter = parseFrontmatter(
      decodeText("text/markdown", skillMd.content) ?? ""
    );

    if (parsedFrontmatter === undefined) {
      return yield* fail("`SKILL.md` must begin with YAML frontmatter");
    }

    const frontmatter = yield* decodeFrontmatter(parsedFrontmatter).pipe(
      Effect.mapError((error) =>
        fail(
          `the frontmatter is not valid Agent Skills frontmatter: ${error.message}`
        )
      )
    );

    if (frontmatter.name !== name) {
      return yield* fail(
        `the frontmatter name "${frontmatter.name}" must equal "${name}"`
      );
    }

    const digest = yield* Digest.Digest;

    const sorted = sources.toSorted(
      Order.mapInput(
        Order.String,
        (file: { readonly path: string }) => file.path
      )
    );

    const resources: McpSkillManifestEntry["resources"][number][] = [];
    const files: McpSkillFile[] = [];
    const children = new Map<string, Map<string, McpDirectoryChild>>();

    for (const file of sorted) {
      const fileUri = `${scheme}${skillPath}/${file.path}`;

      const fileDigest = `sha256:${yield* digest.digestHex(Digest.sha256, file.content)}`;

      const mimeType = mimeTypeFor(file.path);
      const size = file.content.byteLength;

      const resource: McpDirectoryChild =
        file.path === "SKILL.md"
          ? {
              description: frontmatter.description,
              mimeType,
              name,
              size,
              uri: fileUri,
            }
          : {
              mimeType,
              name: file.path.split("/").at(-1) ?? file.path,
              size,
              uri: fileUri,
            };

      files.push({
        bytes: file.content,
        resource,
        text: decodeText(mimeType, file.content),
      });

      resources.push({ digest: fileDigest, size, uri: fileUri });

      const segments = `${skillPath}/${file.path}`.split("/");

      for (let depth = 1; depth < segments.length; depth += 1) {
        const directory = `${scheme}${segments.slice(0, depth).join("/")}`;

        const child: McpDirectoryChild =
          depth === segments.length - 1
            ? resource
            : {
                mimeType: DIRECTORY_MIME_TYPE,
                name: segments[depth] ?? "",
                uri: `${scheme}${segments.slice(0, depth + 1).join("/")}`,
              };

        const siblings =
          children.get(directory) ?? new Map<string, McpDirectoryChild>();

        siblings.set(child.uri, child);
        children.set(directory, siblings);
      }
    }

    const directories = new Map<string, readonly McpDirectoryChild[]>(
      [...children].map(([directory, siblings]) => [
        directory,
        [...siblings.values()],
      ])
    );

    const compiled: CompiledSkill = {
      directories,
      entry: { frontmatter, resources, uri },
      files,
    };

    return compiled;
  }).pipe(Effect.provide(Digest.layerWebCrypto));

export const compileSkills = (skills: readonly McpSkill[]) =>
  // oxlint-disable-next-line unicorn/no-array-method-this-argument -- `Effect.forEach` is not `Array#forEach`; its second argument is the effectful mapper.
  Effect.forEach(skills, (skill) => compileSkill(skill));

export const fileContents = (file: McpSkillFile) =>
  file.text === undefined
    ? {
        blob: Base64.encode(file.bytes),
        mimeType: file.resource.mimeType,
        uri: file.resource.uri,
      }
    : {
        mimeType: file.resource.mimeType,
        text: file.text,
        uri: file.resource.uri,
      };
