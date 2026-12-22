import { retryFailedNotifications } from "@/lib/notifications";
import { json, requireAdmin } from "@/lib/http";

export const dynamic = "force-dynamic";

/** POST /api/admin/retry-notifications – resend failed provider e-mails. */
export async function POST() {
  const denied = await requireAdmin();
  if (denied) return denied;
  const results = await retryFailedNotifications();
  return json({
    attempted: results.length,
    sent: results.filter((r) => r.status === "SENT").length,
    failed: results.filter((r) => r.status === "FAILED").length,
    skipped: results.filter((r) => r.status === "SKIPPED").length,
    results,
  });
}
