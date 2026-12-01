import { ATTACHMENT_ID_PATTERN } from "@mighty-board/board/schema";
import type { Option } from "effect";
import { Context, Effect } from "effect";

import { AttachmentStoreError } from "./errors.ts";

export { AttachmentStoreError } from "./errors.ts";

export const MAX_ATTACHMENT_BYTES = 4 * 1024 * 1024;

export interface AttachmentHead {
  readonly size: number;
}

export interface AttachmentStoreService {
  readonly put: (
    id: string,
    bytes: Uint8Array
  ) => Effect.Effect<void, AttachmentStoreError>;
  readonly get: (
    id: string
  ) => Effect.Effect<Option.Option<Uint8Array>, AttachmentStoreError>;
  readonly head: (
    id: string
  ) => Effect.Effect<Option.Option<AttachmentHead>, AttachmentStoreError>;
}

export class AttachmentStore extends Context.Service<
  AttachmentStore,
  AttachmentStoreService
>()("@mighty-board/server/AttachmentStore") {}

export const isAttachmentId = (value: string): boolean =>
  ATTACHMENT_ID_PATTERN.test(value);

export const requireAttachmentId = (
  operation: "put" | "get" | "head",
  id: string
): Effect.Effect<void, AttachmentStoreError> =>
  isAttachmentId(id)
    ? Effect.void
    : Effect.fail(
        new AttachmentStoreError({
          message: `"${id}" is not an attachment id. Attachment ids are 22 base64url characters. Fix: use the id returned by POST /api/v1/attachments.`,
          operation,
        })
      );
