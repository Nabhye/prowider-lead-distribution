import { prisma } from "@/lib/prisma";
import { acquireAllocationLock } from "@/lib/allocation";
import { currentPeriod } from "@/lib/period";
import { json, requireAdmin } from "@/lib/http";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/reset – wipe leads, assignments, notifications, payments and
 * webhook history; restore quotas, rotation cursors and provider status.
 * Services, providers and allocation rules are kept.
 */
export async function POST() {
  const denied = await requireAdmin();
  if (denied) return denied;
  await prisma.$transaction(async (tx) => {
    await acquireAllocationLock(tx);
    await tx.notification.deleteMany();
    await tx.leadAssignment.deleteMany();
    await tx.lead.deleteMany();
    await tx.paymentEvent.deleteMany();
    await tx.processedWebhookEvent.deleteMany();
    await tx.payment.deleteMany();
    await tx.rotationState.updateMany({ data: { cursor: 0 } });
    await tx.provider.updateMany({
      data: {
        isActive: true,
        monthlyQuota: 10,
        quotaUsed: 0,
        quotaPeriod: currentPeriod(),
        subscriptionStatus: "INACTIVE",
        subscriptionActivatedAt: null,
      },
    });
    await tx.appSetting.upsert({
      where: { key: "simulate_email_failure" },
      update: { value: "false" },
      create: { key: "simulate_email_failure", value: "false" },
    });
  });
  return json({ ok: true, message: "Demo data reset. Providers, services and rules kept." });
}
