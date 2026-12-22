import { z } from "zod";
import { createSubscriptionPayment } from "@/lib/webhook";
import { json, errorJson, readJson } from "@/lib/http";

export const dynamic = "force-dynamic";

const bodySchema = z.object({ providerId: z.coerce.number().int().positive() });

/**
 * POST /api/subscribe – a provider requests a subscription.
 * Creates a PENDING payment only. The subscription is activated exclusively
 * by a verified payment-gateway webhook, never by this call or the frontend.
 */
export async function POST(req: Request) {
  const parsed = bodySchema.safeParse(await readJson(req));
  if (!parsed.success) return errorJson("providerId is required", 422);
  const payment = await createSubscriptionPayment(parsed.data.providerId);
  if (!payment) return errorJson("Provider not found", 404);
  return json(
    {
      paymentId: payment.id,
      orderId: payment.gatewayOrderId,
      amount: payment.amount,
      currency: payment.currency,
      status: payment.status,
      message: "Payment pending. Subscription activates only after the gateway confirms payment via webhook.",
    },
    201,
  );
}
