import { after } from "next/server";
import { retryPendingAllocations } from "@/lib/leads";
import { notifyAssignments } from "@/lib/notifications";
import { json, requireAdmin } from "@/lib/http";

export const dynamic = "force-dynamic";

/** POST /api/admin/retry-allocations – re-run allocation for pending leads. */
export async function POST() {
  const denied = await requireAdmin();
  if (denied) return denied;
  const results = await retryPendingAllocations();
  const newAssignments = results.flatMap((r) => r.assignmentIds);
  if (newAssignments.length) after(() => notifyAssignments(newAssignments).catch(console.error));
  return json({
    attempted: results.length,
    allocated: results.filter((r) => r.allocated).length,
    stillPending: results.filter((r) => !r.allocated).length,
    results: results.map((r) => ({ leadId: r.leadId, allocated: r.allocated, detail: r.detail })),
  });
}
