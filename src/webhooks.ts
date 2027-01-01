import * as models from './generated/models/index.js';

const TOLERANCE_SECONDS = 300;

const READERS = {
  'gift.activated': models.GiftActivatedEventFromJSON,
  'product.canceled': models.ProductCanceledEventFromJSON,
  'product.ending': models.ProductEndingEventFromJSON,
  'product.grant_ended': models.ProductGrantEndedEventFromJSON,
  'product.granted': models.ProductGrantedEventFromJSON,
  'product.past_due': models.ProductPastDueEventFromJSON,
  'product.purchased': models.ProductPurchasedEventFromJSON,
  'product.refunded': models.ProductRefundedEventFromJSON,
  'product.renewed': models.ProductRenewedEventFromJSON,
  'product.resumed': models.ProductResumedEventFromJSON,
  'sale.completed': models.SaleCompletedEventFromJSON,
  'sale.refunded': models.SaleRefundedEventFromJSON,
  'subscription.canceled': models.SubscriptionCanceledEventFromJSON,
  'subscription.ending': models.SubscriptionEndingEventFromJSON,
  'subscription.past_due': models.SubscriptionPastDueEventFromJSON,
  'subscription.renewed': models.SubscriptionRenewedEventFromJSON,
  'subscription.resumed': models.SubscriptionResumedEventFromJSON,
  'subscription.tier_changed': models.SubscriptionTierChangedEventFromJSON,
  'trial.ended': models.TrialEndedEventFromJSON,
  'trial.started': models.TrialStartedEventFromJSON,
  'webhook.ping': models.PingEventFromJSON,
};

/** The types of event this SDK knows. */
export const WEBHOOK_EVENT_TYPES = Object.keys(READERS) as (keyof typeof READERS)[];

/** An event Yard added after this SDK was made. Answer it with a `2xx`, as any you don't handle. */
export interface UnknownWebhookEvent {
  type: 'unknown';
  eventId: string;
  /** The type Yard gave it. */
  eventType: string;
  /** The payload as Yard sent it. */
  payload: Record<string, unknown>;
}

/** Any event, which its `type` tells apart. */
export type WebhookEvent = ReturnType<(typeof READERS)[keyof typeof READERS]> | UnknownWebhookEvent;

/** The request isn't one Yard sent, or not within the last 5 minutes. Answer it with a `401`. */
export class WebhookSignatureError extends Error {
  override name = 'WebhookSignatureError';
}

export interface WebhookRequest {
  /** The body as it arrived. Parsed and written again, it no longer fits its signature. */
  body: string | Uint8Array | ArrayBuffer;
  /** The `Yard-Signature` header. */
  signature: string | null | undefined;
  /** The signing secret, from the webhook's Settings tab. */
  secret: string;
}

/**
 * Reads a webhook, once its signature shows that Yard sent it. Throws a
 * {@link WebhookSignatureError} otherwise.
 *
 * Set the webhook to the SDK's own Yard version, `YARD_VERSION`, in its Settings tab. Yard sends an
 * event again when your server didn't take it, so skip an `eventId` you already processed.
 */
export async function readWebhook({
  body,
  signature,
  secret,
}: WebhookRequest): Promise<WebhookEvent> {
  const sent = typeof body === 'string' ? new TextEncoder().encode(body) : new Uint8Array(body);
  await verify(sent, signature ?? '', secret);
  const payload = JSON.parse(new TextDecoder().decode(sent));
  if (Object.hasOwn(READERS, payload.type)) {
    return READERS[payload.type as keyof typeof READERS](payload);
  }
  return { type: 'unknown', eventId: payload.event_id, eventType: payload.type, payload };
}

async function verify(body: Uint8Array, header: string, secret: string) {
  const fields = new Map(
    header.split(',').map((part): [string, string] => {
      const at = part.indexOf('=');
      return [part.slice(0, at), part.slice(at + 1)];
    }),
  );
  const t = fields.get('t') ?? '';
  const v1 = fields.get('v1') ?? '';
  if (!/^[0-9]+$/.test(t) || !/^[0-9a-f]{64}$/i.test(v1)) {
    throw new WebhookSignatureError('The webhook has no readable signature');
  }
  if (Math.abs(Date.now() / 1000 - Number(t)) > TOLERANCE_SECONDS) {
    throw new WebhookSignatureError("The webhook wasn't signed in the last 5 minutes");
  }
  const encoder = new TextEncoder();
  const signed = new Uint8Array([...encoder.encode(`${t}.`), ...body]);
  const received = Uint8Array.from(v1.match(/../g) ?? [], (byte) => parseInt(byte, 16));
  const hmac = { name: 'HMAC', hash: 'SHA-256' };
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), hmac, false, ['verify']);
  if (!(await crypto.subtle.verify('HMAC', key, received, signed))) {
    throw new WebhookSignatureError("The webhook's signature doesn't fit its body");
  }
}
