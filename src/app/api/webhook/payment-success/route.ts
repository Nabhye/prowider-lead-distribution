import { handlePaymentWebhook, SIGNATURE_HEADER } from "@/lib/webhook";
import { json } from "@/lib/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * POST /api/webhook/payment-success – payment gateway callback.
 * Handles `payment.succeeded` and `payment.failed` events. The raw body is
 * read as text so the HMAC is verified over the exact bytes received.
 */
export async function POST(req: Request) {
  const raw = await req.text();
  const result = await handlePaymentWebhook(raw, req.headers.get(SIGNATURE_HEADER));
  return json({ outcome: result.outcome, message: result.message }, result.httpStatus);
}
