/**
 * Simulated payment-gateway webhook handling.
 *
 * Security & idempotency
 *  1. Signature: header `x-prowider-signature: t=<unix>,v1=<hex>` where
 *     v1 = HMAC_SHA256(WEBHOOK_SECRET, `${t}.${rawBody}`). Compared with
 *     crypto.timingSafeEqual over the *raw* body; timestamps older than 5 min
 *     are rejected (replay protection).
 *  2. Duplicate events: the event id is inserted into processed_webhook_events
 *     (PRIMARY KEY) in the same transaction that applies it. A second delivery
 *     of the same id hits the unique key and is recorded as DUPLICATE.
 *  3. Duplicate payments: the payment moves PENDING -> SUCCEEDED/FAILED with a
 *     conditional UPDATE (WHERE status = 'PENDING'), so even a *different*
 *     event id for an already-finalised payment cannot reset quota again.
 *  4. Every call (valid, duplicate, rejected) is written to payment_events.
 */
import crypto from "node:crypto";
import { z } from "zod";
import { PaymentStatus, Prisma, SubscriptionStatus, WebhookOutcome } from "@prisma/client";
import { prisma, isUniqueViolation } from "./prisma";
import { currentPeriod } from "./period";

export const SIGNATURE_HEADER = "x-prowider-signature";
const TOLERANCE_SECONDS = 300;

export function webhookSecret(): string {
  const s = process.env.WEBHOOK_SECRET;
  if (!s) throw new Error("WEBHOOK_SECRET is not configured");
  return s;
}

export function signPayload(rawBody: string, secret: string, timestamp = Math.floor(Date.now() / 1000)) {
  const v1 = crypto.createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex");
  return `t=${timestamp},v1=${v1}`;
}

export function verifySignature(rawBody: string, header: string | null, secret: string): { ok: boolean; error?: string } {
  if (!header) return { ok: false, error: "Missing signature header" };
  const parts = Object.fromEntries(
    header.split(",").map((kv) => {
      const i = kv.indexOf("=");
      return [kv.slice(0, i).trim(), kv.slice(i + 1).trim()];
    }),
  );
  const t = Number(parts.t);
  const v1 = parts.v1;
  if (!Number.isFinite(t) || !v1 || !/^[0-9a-f]{64}$/i.test(v1)) return { ok: false, error: "Malformed signature header" };
  if (Math.abs(Date.now() / 1000 - t) > TOLERANCE_SECONDS) return { ok: false, error: "Signature timestamp outside tolerance" };
  const expected = crypto.createHmac("sha256", secret).update(`${t}.${rawBody}`).digest();
  const given = Buffer.from(v1, "hex");
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) {
    return { ok: false, error: "Signature mismatch" };
  }
  return { ok: true };
}

export const webhookEventSchema = z.object({
  id: z.string().min(1).max(100),
  type: z.enum(["payment.succeeded", "payment.failed"]),
  created: z.number().int(),
  data: z.object({
    order_id: z.string().min(1),
    amount: z.number().int().positive(),
    currency: z.string().default("INR"),
    failure_reason: z.string().optional(),
  }),
});
export type WebhookEvent = z.infer<typeof webhookEventSchema>;

export type WebhookResult = { httpStatus: number; outcome: WebhookOutcome; message: string; paymentId?: number };

async function logEvent(entry: {
  eventId?: string | null;
  eventType?: string | null;
  paymentId?: number | null;
  signatureValid: boolean;
  outcome: WebhookOutcome;
  message: string;
  payload?: unknown;
}, tx: Prisma.TransactionClient | typeof prisma = prisma) {
  await tx.paymentEvent.create({
    data: {
      eventId: entry.eventId ?? null,
      eventType: entry.eventType ?? null,
      paymentId: entry.paymentId ?? null,
      signatureValid: entry.signatureValid,
      outcome: entry.outcome,
      message: entry.message,
      payload: (entry.payload ?? undefined) as Prisma.InputJsonValue | undefined,
    },
  });
}

class WebhookAbort extends Error {
  constructor(public result: WebhookResult) {
    super(result.message);
  }
}

export async function handlePaymentWebhook(rawBody: string, signatureHeader: string | null): Promise<WebhookResult> {
  let parsedForLog: unknown = undefined;
  try {
    parsedForLog = JSON.parse(rawBody);
  } catch {
    /* logged below */
  }
  const sig = verifySignature(rawBody, signatureHeader, webhookSecret());
  if (!sig.ok) {
    const ev = parsedForLog as { id?: string; type?: string } | undefined;
    await logEvent({
      eventId: typeof ev?.id === "string" ? ev.id : null,
      eventType: typeof ev?.type === "string" ? ev.type : null,
      signatureValid: false,
      outcome: WebhookOutcome.REJECTED,
      message: `Rejected: ${sig.error}`,
      payload: parsedForLog,
    });
    return { httpStatus: 401, outcome: WebhookOutcome.REJECTED, message: `Invalid signature: ${sig.error}` };
  }

  const parsed = webhookEventSchema.safeParse(parsedForLog);
  if (!parsed.success) {
    await logEvent({ signatureValid: true, outcome: WebhookOutcome.REJECTED, message: "Rejected: malformed payload", payload: parsedForLog });
    return { httpStatus: 400, outcome: WebhookOutcome.REJECTED, message: "Malformed webhook payload" };
  }
  const ev = parsed.data;

  try {
    return await prisma.$transaction(async (tx) => {
      // Idempotency key – throws P2002 if this event id was already processed.
      await tx.processedWebhookEvent.create({ data: { eventId: ev.id } });

      const rows = await tx.$queryRaw<{ id: number }[]>`
        SELECT id FROM payments WHERE gateway_order_id = ${ev.data.order_id} FOR UPDATE`;
      if (rows.length === 0) {
        throw new WebhookAbort({ httpStatus: 404, outcome: WebhookOutcome.REJECTED, message: `Unknown order ${ev.data.order_id}` });
      }
      const payment = await tx.payment.findUniqueOrThrow({ where: { id: rows[0].id } });
      if (payment.amount !== ev.data.amount) {
        throw new WebhookAbort({
          httpStatus: 400,
          outcome: WebhookOutcome.REJECTED,
          message: `Amount mismatch (expected ${payment.amount}, got ${ev.data.amount})`,
          paymentId: payment.id,
        });
      }

      const common = { eventId: ev.id, eventType: ev.type, paymentId: payment.id, signatureValid: true, payload: ev };

      if (ev.type === "payment.succeeded") {
        const moved = await tx.payment.updateMany({
          where: { id: payment.id, status: PaymentStatus.PENDING },
          data: { status: PaymentStatus.SUCCEEDED, paidAt: new Date() },
        });
        if (moved.count === 0) {
          const msg = `Payment ${payment.gatewayOrderId} already ${payment.status}; no changes applied`;
          await logEvent({ ...common, outcome: WebhookOutcome.IGNORED, message: msg }, tx);
          return { httpStatus: 200, outcome: WebhookOutcome.IGNORED, message: msg, paymentId: payment.id };
        }
        await tx.provider.update({
          where: { id: payment.providerId },
          data: {
            subscriptionStatus: SubscriptionStatus.ACTIVE,
            subscriptionActivatedAt: new Date(),
            monthlyQuota: 10,
            quotaUsed: 0,
            quotaPeriod: currentPeriod(),
          },
        });
        const msg = `Payment ${payment.gatewayOrderId} succeeded: subscription activated, quota reset to 10`;
        await logEvent({ ...common, outcome: WebhookOutcome.PROCESSED, message: msg }, tx);
        return { httpStatus: 200, outcome: WebhookOutcome.PROCESSED, message: msg, paymentId: payment.id };
      }

      // payment.failed
      const moved = await tx.payment.updateMany({
        where: { id: payment.id, status: PaymentStatus.PENDING },
        data: { status: PaymentStatus.FAILED, failureReason: ev.data.failure_reason ?? "Payment failed" },
      });
      if (moved.count === 0) {
        const msg = `Payment ${payment.gatewayOrderId} already ${payment.status}; failure ignored`;
        await logEvent({ ...common, outcome: WebhookOutcome.IGNORED, message: msg }, tx);
        return { httpStatus: 200, outcome: WebhookOutcome.IGNORED, message: msg, paymentId: payment.id };
      }
      // Only roll back the "pending payment" marker; an already-active
      // subscription is not cancelled by a failed renewal attempt.
      await tx.provider.updateMany({
        where: { id: payment.providerId, subscriptionStatus: SubscriptionStatus.PENDING_PAYMENT },
        data: { subscriptionStatus: SubscriptionStatus.INACTIVE },
      });
      const msg = `Payment ${payment.gatewayOrderId} failed (${ev.data.failure_reason ?? "no reason"}); subscription not activated`;
      await logEvent({ ...common, outcome: WebhookOutcome.PROCESSED, message: msg }, tx);
      return { httpStatus: 200, outcome: WebhookOutcome.PROCESSED, message: msg, paymentId: payment.id };
    });
  } catch (e) {
    if (isUniqueViolation(e)) {
      const msg = `Duplicate event ${ev.id} ignored (already processed)`;
      await logEvent({ eventId: ev.id, eventType: ev.type, signatureValid: true, outcome: WebhookOutcome.DUPLICATE, message: msg, payload: ev });
      return { httpStatus: 200, outcome: WebhookOutcome.DUPLICATE, message: msg };
    }
    if (e instanceof WebhookAbort) {
      // Transaction rolled back (event id NOT consumed) – log separately.
      await logEvent({
        eventId: ev.id,
        eventType: ev.type,
        paymentId: e.result.paymentId ?? null,
        signatureValid: true,
        outcome: e.result.outcome,
        message: `Rejected: ${e.result.message}`,
        payload: ev,
      });
      return e.result;
    }
    throw e;
  }
}

/** Create a pending payment for a provider's subscription request. */
export const SUBSCRIPTION_AMOUNT_PAISE = 99_900; // ₹999 / month

export async function createSubscriptionPayment(providerId: number) {
  return prisma.$transaction(async (tx) => {
    const provider = await tx.provider.findUnique({ where: { id: providerId } });
    if (!provider) return null;
    const payment = await tx.payment.create({
      data: {
        providerId,
        gatewayOrderId: `order_${crypto.randomBytes(9).toString("hex")}`,
        amount: SUBSCRIPTION_AMOUNT_PAISE,
        status: PaymentStatus.PENDING,
      },
    });
    if (provider.subscriptionStatus !== SubscriptionStatus.ACTIVE) {
      await tx.provider.update({ where: { id: providerId }, data: { subscriptionStatus: SubscriptionStatus.PENDING_PAYMENT } });
    }
    return payment;
  });
}
