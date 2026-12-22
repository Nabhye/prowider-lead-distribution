import { Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import { currentPeriod } from "./period";

export type ProviderSummary = {
  id: number;
  name: string;
  email: string;
  isActive: boolean;
  services: { id: number; name: string }[];
  monthlyQuota: number;
  quotaUsedThisMonth: number;
  remainingQuota: number;
  totalLeadsReceived: number;
  subscriptionStatus: string;
};

export async function getProviderSummaries(): Promise<ProviderSummary[]> {
  const period = currentPeriod();
  const [providers, counts] = await Promise.all([
    prisma.provider.findMany({
      orderBy: { id: "asc" },
      include: { services: { include: { service: true }, orderBy: { serviceId: "asc" } } },
    }),
    prisma.leadAssignment.groupBy({ by: ["providerId"], _count: { _all: true } }),
  ]);
  const countMap = new Map(counts.map((c) => [c.providerId, c._count._all]));
  return providers.map((p) => {
    const used = p.quotaPeriod === period ? p.quotaUsed : 0;
    return {
      id: p.id,
      name: p.name,
      email: p.email,
      isActive: p.isActive,
      services: p.services.map((s) => ({ id: s.service.id, name: s.service.name })),
      monthlyQuota: p.monthlyQuota,
      quotaUsedThisMonth: used,
      remainingQuota: Math.max(0, p.monthlyQuota - used),
      totalLeadsReceived: countMap.get(p.id) ?? 0,
      subscriptionStatus: p.subscriptionStatus,
    };
  });
}

export type ProviderLeadRow = {
  assignmentId: number;
  leadId: number;
  customerName: string;
  mobile: string;
  city: string;
  service: string;
  serviceId: number;
  description: string;
  receivedAt: string;
  reason: string;
  notificationStatus: string | null;
};

export async function getProviderLeads(opts: {
  providerId: number;
  search?: string;
  serviceId?: number;
  page?: number;
  pageSize?: number;
}) {
  const pageSize = Math.min(50, Math.max(1, opts.pageSize ?? 5));
  const page = Math.max(1, opts.page ?? 1);
  const search = opts.search?.trim();

  const leadWhere: Prisma.LeadWhereInput = {};
  if (opts.serviceId) leadWhere.serviceId = opts.serviceId;
  if (search) {
    leadWhere.OR = [
      { customerName: { contains: search, mode: "insensitive" } },
      { mobile: { contains: search } },
      { city: { contains: search, mode: "insensitive" } },
      { description: { contains: search, mode: "insensitive" } },
    ];
  }
  const where: Prisma.LeadAssignmentWhereInput = { providerId: opts.providerId, lead: leadWhere };

  const [total, rows] = await Promise.all([
    prisma.leadAssignment.count({ where }),
    prisma.leadAssignment.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: { lead: { include: { service: true } }, notification: { select: { status: true } } },
    }),
  ]);

  const items: ProviderLeadRow[] = rows.map((a) => ({
    assignmentId: a.id,
    leadId: a.leadId,
    customerName: a.lead.customerName,
    mobile: a.lead.mobile,
    city: a.lead.city,
    service: a.lead.service.name,
    serviceId: a.lead.serviceId,
    description: a.lead.description,
    receivedAt: a.createdAt.toISOString(),
    reason: a.reason,
    notificationStatus: a.notification?.status ?? null,
  }));
  return { items, total, page, pageSize, totalPages: Math.max(1, Math.ceil(total / pageSize)) };
}

/**
 * Cheap fingerprint of everything the dashboard shows. The SSE stream polls
 * this from the database (works across serverless instances, unlike an
 * in-memory event bus) and pushes an "update" when it changes.
 */
export async function getChangeFingerprint(): Promise<string> {
  const rows = await prisma.$queryRaw<{ fp: string }[]>`
    SELECT CONCAT_WS('|',
      (SELECT COUNT(*) FROM lead_assignments),
      (SELECT COALESCE(MAX(id), 0) FROM lead_assignments),
      (SELECT COUNT(*) FROM leads),
      (SELECT COALESCE(EXTRACT(EPOCH FROM MAX(updated_at)), 0) FROM leads),
      (SELECT COALESCE(EXTRACT(EPOCH FROM MAX(updated_at)), 0) FROM providers),
      (SELECT COALESCE(EXTRACT(EPOCH FROM MAX(updated_at)), 0) FROM notifications)
    ) AS fp`;
  return rows[0]?.fp ?? "";
}
