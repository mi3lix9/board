import {
  WEBHOOK_DELIVERY_HEADER,
  WEBHOOK_EVENT_HEADER,
  WEBHOOK_SIGNATURE_HEADER,
  verifyWebhookSignature,
} from "@mighty-board/board/webhook-signature";
import { Effect } from "effect";

export const webhookHeaders = {
  delivery: WEBHOOK_DELIVERY_HEADER,
  event: WEBHOOK_EVENT_HEADER,
  signature: WEBHOOK_SIGNATURE_HEADER,
} as const;

export const verifyWebhookEffect = verifyWebhookSignature;

export const verifyWebhook = (
  secret: string,
  body: string,
  signature: string | null | undefined
): Promise<boolean> =>
  signature === null || signature === undefined
    ? Promise.resolve(false)
    : Effect.runPromise(verifyWebhookSignature(secret, body, signature));
