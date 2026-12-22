/**
 * Lead distribution engine.
 *
 * Concurrency model
 * -----------------
 * Every allocation runs inside ONE database transaction that first takes a
 * transaction-scoped Postgres advisory lock (pg_advisory_xact_lock). This
 * serialises allocations across every app instance / serverless function, so
 * the rotation cursor and quota checks are always read and written
 * consistently. The lock is released automatically on COMMIT/ROLLBACK, so a
 * crashed request can never leave it held.
 *
 * Defence in depth (in case anything ever bypasses the lock):
 *   - quota is consumed with an atomic conditional UPDATE ... WHERE used < quota
 *     -> if 0 rows change, the whole transaction is rolled back;
 *   - UNIQUE(lead_id, provider_id) prevents a provider receiving a lead twice;
 *   - UNIQUE(mobile, service_id) prevents duplicate enquiries;
 *   - assignments + quota + cursor + lead status are written in the same
 *     transaction, so an allocation is all-or-nothing (never partial).
 */
import { Prisma, LeadStatus, RuleType } from "@prisma/client";
import { currentPeriod } from "./period";

type Tx = Prisma.TransactionClient;

/** Arbitrary constant key for the global allocation advisory lock. */
const ALLOCATION_LOCK_KEY = 872_431_001;

export async function acquireAllocationLock(tx: Tx) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${ALLOCATION_LOCK_KEY}::bigint)`;
}

/** Thrown when an atomic guard fails mid-allocation; forces a full rollback. */
export class AllocationConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AllocationConflictError";
  }
}

export type AllocationResult =
  | { allocated: true; providerIds: number[]; assignmentIds: number[] }
  | { allocated: false; reason: string };

type ProviderState = {
  id: number;
  name: string;
  isActive: boolean;
  monthlyQuota: number;
  quotaUsed: number;
  quotaPeriod: string;
};

function remainingQuota(p: ProviderState, period: string) {
  const used = p.quotaPeriod === period ? p.quotaUsed : 0; // new month -> fresh quota
  return p.monthlyQuota - used;
}

function ineligibility(p: ProviderState | undefined, period: string): string | null {
  if (!p) return "not found";
  if (!p.isActive) return "inactive";
  if (remainingQuota(p, period) <= 0) return "monthly quota exhausted";
  return null;
}

/**
 * Allocate `leadId` according to the persisted rules for its service.
 * MUST be called inside a transaction that already holds the allocation lock.
 * Either fully allocates the lead (exactly `providersPerLead` providers) or
 * marks it PENDING_ALLOCATION with a recorded reason – never a partial result.
 */
export async function allocateLead(tx: Tx, leadId: number): Promise<AllocationResult> {
  const period = currentPeriod();

  const lead = await tx.lead.findUniqueOrThrow({
    where: { id: leadId },
    include: { assignments: { select: { id: true } } },
  });
  if (lead.status === LeadStatus.ALLOCATED || lead.assignments.length > 0) {
    // Idempotency: never allocate the same lead twice.
    return { allocated: false, reason: "Lead is already allocated" };
  }

  const service = await tx.service.findUniqueOrThrow({ where: { id: lead.serviceId } });
  const rules = await tx.allocationRule.findMany({
    where: { serviceId: lead.serviceId },
    orderBy: [{ type: "asc" }, { position: "asc" }],
  });
  const mandatoryIds = rules.filter((r) => r.type === RuleType.MANDATORY).map((r) => r.providerId);
  const pool = rules
    .filter((r) => r.type === RuleType.ROTATION && !mandatoryIds.includes(r.providerId))
    .map((r) => r.providerId);

  const providers = await tx.provider.findMany({
    where: { id: { in: [...mandatoryIds, ...pool] } },
    select: { id: true, name: true, isActive: true, monthlyQuota: true, quotaUsed: true, quotaPeriod: true },
  });
  const byId = new Map(providers.map((p) => [p.id, p]));

  const fail = async (reason: string): Promise<AllocationResult> => {
    await tx.lead.update({
      where: { id: leadId },
      data: { status: LeadStatus.PENDING_ALLOCATION, pendingReason: reason },
    });
    return { allocated: false, reason };
  };

  // 1) Mandatory providers: rules must not be silently violated.
  const blocked = mandatoryIds
    .map((id) => ({ id, why: ineligibility(byId.get(id), period) }))
    .filter((x) => x.why !== null);
  if (blocked.length > 0) {
    return fail(
      "Mandatory provider unavailable: " +
        blocked.map((b) => `${byId.get(b.id)?.name ?? `Provider ${b.id}`} (${b.why})`).join(", "),
    );
  }

  // 2) Remaining slots via persistent round-robin over the rotation pool.
  const needed = service.providersPerLead - mandatoryIds.length;
  const rotation = await tx.rotationState.upsert({
    where: { serviceId: service.id },
    update: {},
    create: { serviceId: service.id, cursor: 0 },
  });

  const chosen: number[] = [];
  let lastIdx = -1;
  const skipped: string[] = [];
  for (let i = 0; i < pool.length && chosen.length < needed; i++) {
    const idx = (rotation.cursor + i) % pool.length;
    const pid = pool[idx];
    const why = ineligibility(byId.get(pid), period);
    if (why) {
      skipped.push(`${byId.get(pid)?.name ?? `Provider ${pid}`} (${why})`);
      continue;
    }
    chosen.push(pid);
    lastIdx = idx;
  }
  if (chosen.length < needed) {
    return fail(
      `Only ${chosen.length} of ${needed} rotation providers available. Unavailable: ${skipped.join(", ")}`,
    );
  }

  // 3) Consume quota atomically. The WHERE clause is the real guard: if a
  //    provider became inactive / full concurrently, 0 rows change and we
  //    roll back the entire transaction.
  const recipients = [
    ...mandatoryIds.map((id) => ({ id, reason: RuleType.MANDATORY })),
    ...chosen.map((id) => ({ id, reason: RuleType.ROTATION })),
  ];
  for (const r of recipients) {
    const updated = await tx.$executeRaw`
      UPDATE providers
         SET quota_used   = CASE WHEN quota_period = ${period} THEN quota_used + 1 ELSE 1 END,
             quota_period = ${period},
             updated_at   = NOW()
       WHERE id = ${r.id}
         AND is_active = TRUE
         AND (CASE WHEN quota_period = ${period} THEN quota_used ELSE 0 END) < monthly_quota`;
    if (updated !== 1) {
      throw new AllocationConflictError(`Provider ${r.id} quota/active state changed during allocation`);
    }
  }

  // 4) Assignments + their notification records (unique(lead, provider)).
  const assignmentIds: number[] = [];
  for (const r of recipients) {
    const a = await tx.leadAssignment.create({
      data: { leadId, providerId: r.id, reason: r.reason, notification: { create: {} } },
      select: { id: true },
    });
    assignmentIds.push(a.id);
  }

  // 5) Advance the persistent rotation cursor past the last provider used.
  if (pool.length > 0 && lastIdx >= 0) {
    await tx.rotationState.update({
      where: { serviceId: service.id },
      data: { cursor: (lastIdx + 1) % pool.length },
    });
  }

  await tx.lead.update({
    where: { id: leadId },
    data: { status: LeadStatus.ALLOCATED, pendingReason: null, allocatedAt: new Date() },
  });

  return { allocated: true, providerIds: recipients.map((r) => r.id), assignmentIds };
}

export const TX_OPTIONS = {
  maxWait: 20_000, // wait for a pooled connection
  timeout: 20_000, // whole transaction incl. waiting for the advisory lock
  isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
} as const;
