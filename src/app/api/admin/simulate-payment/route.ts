import crypto from "node:crypto";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { createSubscriptionPayment, handlePaymentWebhook, signPayload, webhookSecret, type WebhookEvent } from "@/lib/webhook";
import { currentPeriod } from "@/lib/period";
import { json, errorJson, readJson, requireAdmin } from "@/lib/http";

export const dynamic = "force-dynamic";

const schema = z.object({
  providerId: z.coerce.number().int().min(1),
  scenario: z.enum(["success", "failed", "duplicate", "invalid_signature"]),
});

async function providerSnapshot(providerId: number) {
  const p = await prisma.provider.findUniqueOrThrow({ where: { id: providerId } });
  const used = p.quotaPeriod === currentPeriod() ? p.quotaUsed : 0;
  return { subscriptionStatus: p.subscriptionStatus, quotaUsed: used, remainingQuota: p.monthlyQuota - used };
}

function makeEvent(type: WebhookEvent["type"], orderId: string, amount: number, failureReason?: string): WebhookEvent {
  return {
    id: `evt_${crypto.randomBytes(10).toString("hex")}`,
    type,
    created: Math.floor(Date.now() / 1000),
    data: { order_id: orderId, amount, currency: "INR", ...(failureReason ? { failure_reason: failureReason } : {}) },
  };
}

/**
 * POST /api/admin/simulate-payment – plays the role of the payment gateway.
 * Creates a pending subscription payment, then delivers signed (or
 * deliberately badly-signed) webhook events through the SAME handler the
 * public /api/webhook/payment-success endpoint uses.
 */
export async function POST(req: Request) {
  const denied = await requireAdmin();
  if (denied) return denied;
  const parsed = schema.safeParse(await readJson(req));
  if (!parsed.success) return errorJson("providerId and scenario are required", 422);
  const { providerId, scenario } = parsed.data;

  const before = await providerSnapshot(providerId);
  const payment = await createSubscriptionPayment(providerId);
  if (!payment) return errorJson("Provider not found", 404);
  const steps: { step: string; httpStatus?: number; outcome?: string; message: string }[] = [
    { step: "POST /api/subscribe", message: `Pending payment ${payment.gatewayOrderId} created (₹${payment.amount / 100})` },
  ];
  const secret = webhookSecret();

  const deliver = async (label: string, ev: WebhookEvent, signWith = secret, tamper = false) => {
    const raw = JSON.stringify(ev);
    const header = signPayload(raw, signWith);
    const body = tamper ? raw.replace(`"amount":${ev.data.amount}`, `"amount":1`) : raw;
    const r = await handlePaymentWebhook(body, header);
    steps.push({ step: label, httpStatus: r.httpStatus, outcome: r.outcome, message: r.message });
    return r;
  };

  if (scenario === "success") {
    await deliver("Webhook payment.succeeded", makeEvent("payment.succeeded", payment.gatewayOrderId, payment.amount));
  } else if (scenario === "failed") {
    await deliver(
      "Webhook payment.failed",
      makeEvent("payment.failed", payment.gatewayOrderId, payment.amount, "Card declined by issuing bank"),
    );
  } else if (scenario === "duplicate") {
    const ev = makeEvent("payment.succeeded", payment.gatewayOrderId, payment.amount);
    await deliver("Webhook #1 (original)", ev);
    // Same event delivered 3 more times concurrently – must all be DUPLICATE.
    await Promise.all([1, 2, 3].map((i) => deliver(`Webhook #${i + 1} (same event id, concurrent)`, ev)));
    // A new event id for the already-paid order must not reset quota again.
    await deliver("Webhook with NEW event id for same paid order", makeEvent("payment.succeeded", payment.gatewayOrderId, payment.amount));
  } else {
    const ev = makeEvent("payment.succeeded", payment.gatewayOrderId, payment.amount);
    await deliver("Webhook signed with WRONG secret", ev, "not-the-real-secret");
    await deliver("Webhook with tampered body (amount changed after signing)", ev, secret, true);
  }

  const after = await providerSnapshot(providerId);
  const finalPayment = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
  return json({ scenario, providerId, before, after, paymentStatus: finalPayment.status, steps });
}
