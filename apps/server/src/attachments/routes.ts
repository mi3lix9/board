import type { Board, Actor } from "@mighty-board/board";
import { Effect, Option, Schema, Stream } from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Base64Url from "effect/encoding/Base64Url";

import { errorResponse } from "../error-envelope.ts";
import { MAX_ATTACHMENT_BYTES, isAttachmentId } from "./store.ts";
import type { AttachmentStoreService } from "./store.ts";

export const ATTACHMENTS_PATH = "/api/v1/attachments";

export const isAttachmentsPath = (pathname: string) =>
  pathname === ATTACHMENTS_PATH || pathname.startsWith(`${ATTACHMENTS_PATH}/`);

const FILENAME_HEADER = "x-board-filename";

const DEFAULT_NAME = "attachment";

const DEFAULT_TYPE = "application/octet-stream";

const MEDIA_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/u;

const INLINE_TYPES = [
  /^image\/(?!svg)[a-z0-9.+-]+$/u,
  /^video\/[a-z0-9.+-]+$/u,
  /^text\/plain$/u,
];

const mediaTypeOf = (header: string | null) => {
  const essence = (header ?? "").split(";")[0]?.trim().toLowerCase() ?? "";

  return MEDIA_TYPE.test(essence) ? essence : DEFAULT_TYPE;
};

const nameOf = (header: string | null) => {
  const decoded = Option.getOrElse(
    Option.liftThrowable(decodeURIComponent)(header ?? ""),
    () => header ?? ""
  );

  const cleaned = decoded
    .replaceAll(/\p{Cc}/gu, "")
    .trim()
    .slice(0, 255);

  return cleaned === "" ? DEFAULT_NAME : cleaned;
};

const isInline = (type: string) =>
  INLINE_TYPES.some((pattern) => pattern.test(type));

const dispositionFor = (type: string, name: string) => {
  if (isInline(type)) {
    return "inline";
  }

  const ascii = name.replaceAll(/[^\u0020-\u007E]|["\\]/gu, "_");

  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
};

const tooLarge = () =>
  errorResponse(
    413,
    "payload_too_large",
    `The attachment is larger than ${String(MAX_ATTACHMENT_BYTES)} bytes. Fix: upload a file of at most 4 MB.`
  );

const concat = (chunks: readonly Uint8Array[], size: number) => {
  const bytes = new Uint8Array(size);
  let offset = 0;

  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return bytes;
};

interface Collected {
  readonly chunks: readonly Uint8Array[];
  readonly size: number;
}

const readBody = (request: Request) =>
  Stream.fromReadableStream({
    evaluate: () => request.body ?? new ReadableStream<Uint8Array>(),
    onError: (cause) => cause,
  }).pipe(
    Stream.scan(
      (): Collected => ({ chunks: [], size: 0 }),
      (seen, chunk: Uint8Array) => ({
        chunks: [...seen.chunks, chunk],
        size: seen.size + chunk.byteLength,
      })
    ),
    Stream.takeUntil((seen) => seen.size > MAX_ATTACHMENT_BYTES),
    Stream.runLast,
    Effect.map((last) =>
      Option.getOrElse(last, (): Collected => ({ chunks: [], size: 0 }))
    ),
    Effect.orElseSucceed((): Collected => ({ chunks: [], size: 0 }))
  );

const storageFailure = (message: string) =>
  errorResponse(503, "storage_unavailable", message);

interface Dependencies {
  readonly board: Board["Service"];
  readonly random: SecureRandom.SecureRandom["Service"];
  readonly store: AttachmentStoreService;
}

const uploadFile = (deps: Dependencies, request: Request, actor: Actor) =>
  Effect.gen(function* upload() {
    const { board, random, store } = deps;
    const declared = Number(request.headers.get("content-length") ?? 0);

    if (declared > MAX_ATTACHMENT_BYTES) {
      return tooLarge();
    }

    const collected = yield* readBody(request);

    if (collected.size > MAX_ATTACHMENT_BYTES) {
      return tooLarge();
    }

    if (collected.size === 0) {
      return errorResponse(
        400,
        "invalid_request",
        `The request body is empty. Fix: send the file's bytes as the raw body with its \`content-type\` and \`${FILENAME_HEADER}\` headers.`
      );
    }

    const bytes = concat(collected.chunks, collected.size);
    const id = Base64Url.encode(yield* random.randomBytes(16));
    const name = nameOf(request.headers.get(FILENAME_HEADER));
    const type = mediaTypeOf(request.headers.get("content-type"));

    yield* store.put(id, bytes);
    yield* board.attachmentRecord(actor, {
      id,
      mediaType: type,
      name,
      size: bytes.byteLength,
    });

    return Response.json(
      { id, name, size: bytes.byteLength, type },
      { status: 201 }
    );
  }).pipe(
    Effect.catchTag("AttachmentStoreError", (failure) =>
      Effect.succeed(storageFailure(failure.message))
    )
  );

const downloadFile = (deps: Dependencies, id: string, actor: Actor) =>
  Effect.gen(function* download() {
    const { board, store } = deps;

    const found = isAttachmentId(id)
      ? yield* board.inspect((state) => {
          const attachment = state.attachments.get(id);

          return attachment === undefined
            ? undefined
            : {
                attachment,
                channels: attachment.carriers.flatMap((messageId) => {
                  const message = state.messages.get(messageId);

                  return message === undefined || message.deleted
                    ? []
                    : [message.channel];
                }),
              };
        })
      : undefined;

    if (found === undefined) {
      return errorResponse(
        404,
        "not_found",
        `No attachment ${id}. Fix: use an id from a message's attachments or from an upload response.`
      );
    }

    const permitted =
      found.attachment.by.principal === actor.principal ||
      found.channels.some((channel) => board.canRead(actor.principal, channel));

    if (!permitted) {
      return errorResponse(
        403,
        "forbidden",
        "You can read an attachment only if you uploaded it or can read a message that carries it. Fix: ask for access to the channel it was posted in."
      );
    }

    const bytes = yield* store.get(id);

    if (Option.isNone(bytes)) {
      return errorResponse(
        404,
        "not_found",
        `Attachment ${id} is recorded but its file is missing from storage. Fix: upload it again.`
      );
    }

    const { mediaType, name } = found.attachment;

    return new Response(Uint8Array.from(bytes.value).buffer, {
      headers: {
        "cache-control": "private, max-age=31536000, immutable",
        "content-disposition": dispositionFor(mediaType, name),
        "content-length": String(bytes.value.byteLength),
        "content-security-policy": "sandbox",
        "content-type":
          mediaType === "text/plain" ? "text/plain; charset=utf-8" : mediaType,
        "x-content-type-options": "nosniff",
      },
    });
  }).pipe(
    Effect.catchTag("AttachmentStoreError", (failure) =>
      Effect.succeed(storageFailure(failure.message))
    )
  );

const methodNotAllowed = (message: string) =>
  Effect.succeed(errorResponse(405, "method_not_allowed", message));

export const makeAttachmentRoutes = (
  board: Board["Service"],
  store: AttachmentStoreService
) =>
  Effect.gen(function* attachmentRoutes() {
    const random = yield* SecureRandom.SecureRandom;
    const deps: Dependencies = { board, random, store };

    const handle = (
      request: Request,
      pathname: string,
      actor: Actor
    ): Effect.Effect<Response> => {
      if (pathname === ATTACHMENTS_PATH) {
        return request.method === "POST"
          ? uploadFile(deps, request, actor)
          : methodNotAllowed(
              "Attachments are uploaded with POST. Fix: POST the raw file to /api/v1/attachments."
            );
      }

      return request.method === "GET"
        ? downloadFile(deps, pathname.slice(ATTACHMENTS_PATH.length + 1), actor)
        : methodNotAllowed(
            "An attachment is read with GET. Fix: GET /api/v1/attachments/{id}."
          );
    };

    return { handle };
  });

const OpenApiDocument = Schema.Record(Schema.String, Schema.Json);

const decodeDocument = Schema.decodeOption(
  Schema.fromJsonString(OpenApiDocument)
);

const isRecord = Schema.is(Schema.Record(Schema.String, Schema.Json));

const NO_PATHS: Readonly<Record<string, Schema.Json>> = {};

const existingPaths = (document: Readonly<Record<string, Schema.Json>>) => {
  const { paths } = document;

  return isRecord(paths) ? paths : NO_PATHS;
};

const bearer = [{ bearer: [] }];

const errorResponses = {
  "401": { description: "Not authenticated." },
  "403": { description: "The caller cannot read this attachment." },
  "404": { description: "No such attachment." },
  "413": { description: "The file is larger than 4 MB." },
};

const attachmentPaths = {
  [ATTACHMENTS_PATH]: {
    post: {
      description:
        "Uploads one file of at most 4 MB as the raw request body. Pass the returned id in `attachments` when posting a message.",
      operationId: "attachment_upload",
      parameters: [
        {
          description: "The file name, URL-encoded.",
          in: "header",
          name: FILENAME_HEADER,
          schema: { type: "string" },
        },
      ],
      requestBody: {
        content: { "*/*": { schema: { format: "binary", type: "string" } } },
        required: true,
      },
      responses: {
        "201": {
          content: {
            "application/json": {
              schema: {
                properties: {
                  id: { type: "string" },
                  name: { type: "string" },
                  size: { type: "integer" },
                  type: { type: "string" },
                },
                required: ["id", "name", "type", "size"],
                type: "object",
              },
            },
          },
          description: "The stored attachment.",
        },
        ...errorResponses,
      },
      security: bearer,
    },
  },
  [`${ATTACHMENTS_PATH}/{id}`]: {
    get: {
      description:
        "Downloads an attachment you uploaded or can read through a message that carries it. Images, video and plain text are served inline, everything else as a download, always under `content-security-policy: sandbox`.",
      operationId: "attachment_get",
      parameters: [
        {
          in: "path",
          name: "id",
          required: true,
          schema: { type: "string" },
        },
      ],
      responses: {
        "200": {
          content: {
            "*/*": { schema: { format: "binary", type: "string" } },
          },
          description: "The file's bytes.",
        },
        ...errorResponses,
      },
      security: bearer,
    },
  },
};

export const withAttachmentPaths = (
  response: Response
): Effect.Effect<Response> =>
  response.status === 200
    ? Effect.promise(() => response.text()).pipe(
        Effect.map((text) => {
          const document = decodeDocument(text);

          return Option.isNone(document)
            ? new Response(text, {
                headers: response.headers,
                status: response.status,
              })
            : Response.json(
                Object.fromEntries(
                  Object.entries(document.value).map(([key, value]) => [
                    key,
                    key === "paths"
                      ? Object.fromEntries([
                          ...Object.entries(existingPaths(document.value)),
                          ...Object.entries(attachmentPaths),
                        ])
                      : value,
                  ])
                ),
                { headers: { "content-type": "application/json" } }
              );
        })
      )
    : Effect.succeed(response);
