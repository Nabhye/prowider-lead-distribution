import { prisma } from "@/lib/prisma";
import { getProviderSummaries } from "@/lib/dashboard";
import { getSetting } from "@/lib/settings";
import { json, requireAdmin } from "@/lib/http";

export const dynamic = "force-dynamic";

/** GET /api/admin/overview – quotas, pending allocations, notifications, payments. */
export async function GET() {
  const denied = await requireAdmin();
  if (denied) return denied;

  const [providers, pendingLeads, notificationCounts, failedNotifications, payments, events, rotation, emailFailure, leadCounts] =
    await Promise.all([
      getProviderSummaries(),
      prisma.lead.findMany({
        where: { status: "PENDING_ALLOCATION" },
        orderBy: { createdAt: "asc" },
        take: 50,
        include: { service: true },
      }),
      prisma.notification.groupBy({ by: ["status"], _count: { _all: true } }),
      prisma.notification.findMany({
        where: { status: "FAILED" },
        orderBy: { id: "asc" },
        take: 20,
        include: { assignment: { include: { provider: true } } },
      }),
      prisma.payment.findMany({ orderBy: { id: "desc" }, take: 10, include: { provider: true } }),
      prisma.paymentEvent.findMany({ orderBy: { id: "desc" }, take: 20 }),
      prisma.rotationState.findMany({ orderBy: { serviceId: "asc" } }),
      getSetting("simulate_email_failure"),
      prisma.lead.groupBy({ by: ["status"], _count: { _all: true } }),
    ]);

  return json({
    providers,
    pendingLeads: pendingLeads.map((l) => ({
      id: l.id,
      customerName: l.customerName,
      mobile: l.mobile,
      service: l.service.name,
      reason: l.pendingReason,
      createdAt: l.createdAt,
    })),
    leadCounts: Object.fromEntries(leadCounts.map((c) => [c.status, c._count._all])),
    notificationCounts: Object.fromEntries(notificationCounts.map((c) => [c.status, c._count._all])),
    failedNotifications: failedNotifications.map((n) => ({
      id: n.id,
      provider: n.assignment.provider.name,
      leadId: n.assignment.leadId,
      attempts: n.attempts,
      lastError: n.lastError,
    })),
    payments: payments.map((p) => ({
      id: p.id,
      orderId: p.gatewayOrderId,
      provider: p.provider.name,
      amount: p.amount,
      status: p.status,
      failureReason: p.failureReason,
      createdAt: p.createdAt,
    })),
    paymentEvents: events.map((e) => ({
      id: e.id,
      eventId: e.eventId,
      eventType: e.eventType,
      outcome: e.outcome,
      signatureValid: e.signatureValid,
      message: e.message,
      createdAt: e.createdAt,
    })),
    rotation: rotation.map((r) => ({ serviceId: r.serviceId, cursor: r.cursor })),
    settings: { simulateEmailFailure: emailFailure === "true" },
  });
}
