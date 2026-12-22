import { LeadStatus } from "@prisma/client";
import { prisma, isUniqueViolation } from "./prisma";
import { acquireAllocationLock, allocateLead, AllocationConflictError, TX_OPTIONS } from "./allocation";
import type { EnquiryInput } from "./validation";

export class DuplicateEnquiryError extends Error {
  constructor() {
    super("An enquiry for this service has already been submitted from this mobile number.");
    this.name = "DuplicateEnquiryError";
  }
}

export type SubmitResult = {
  leadId: number;
  status: LeadStatus;
  providerIds: number[];
  assignmentIds: number[];
  pendingReason: string | null;
};

/**
 * Save the enquiry and distribute it, atomically.
 *  - The lead row and its allocation commit together (or not at all).
 *  - If the rules can't be satisfied the lead is still saved, as
 *    PENDING_ALLOCATION with the reason recorded – it is never lost.
 *  - Duplicate (mobile, service) is rejected by the DB unique index, which is
 *    race-proof under simultaneous submissions.
 */
export async function submitEnquiry(input: EnquiryInput): Promise<SubmitResult> {
  try {
    return await prisma.$transaction(async (tx) => {
      await acquireAllocationLock(tx);
      const lead = await tx.lead.create({
        data: {
          customerName: input.customerName,
          mobile: input.mobile,
          city: input.city,
          serviceId: input.serviceId,
          description: input.description,
          status: LeadStatus.PENDING_ALLOCATION,
          pendingReason: "Allocation in progress",
        },
      });
      const res = await allocateLead(tx, lead.id);
      return res.allocated
        ? {
            leadId: lead.id,
            status: LeadStatus.ALLOCATED,
            providerIds: res.providerIds,
            assignmentIds: res.assignmentIds,
            pendingReason: null,
          }
        : { leadId: lead.id, status: LeadStatus.PENDING_ALLOCATION, providerIds: [], assignmentIds: [], pendingReason: res.reason };
    }, TX_OPTIONS);
  } catch (e) {
    if (isUniqueViolation(e)) throw new DuplicateEnquiryError();
    if (e instanceof AllocationConflictError) {
      // Allocation rolled back as a whole; persist the lead as pending so it
      // is not lost and can be retried from the test panel.
      try {
        const lead = await prisma.lead.create({
          data: {
            customerName: input.customerName,
            mobile: input.mobile,
            city: input.city,
            serviceId: input.serviceId,
            description: input.description,
            status: LeadStatus.PENDING_ALLOCATION,
            pendingReason: `Allocation conflict, retry required: ${e.message}`,
          },
        });
        return { leadId: lead.id, status: lead.status, providerIds: [], assignmentIds: [], pendingReason: lead.pendingReason };
      } catch (e2) {
        if (isUniqueViolation(e2)) throw new DuplicateEnquiryError();
        throw e2;
      }
    }
    throw e;
  }
}

/** Re-run allocation for every lead still pending (oldest first). */
export async function retryPendingAllocations() {
  const pending = await prisma.lead.findMany({
    where: { status: LeadStatus.PENDING_ALLOCATION },
    orderBy: { createdAt: "asc" },
    select: { id: true },
  });
  const results: { leadId: number; allocated: boolean; detail: string; assignmentIds: number[] }[] = [];
  for (const { id } of pending) {
    try {
      const r = await prisma.$transaction(async (tx) => {
        await acquireAllocationLock(tx);
        return allocateLead(tx, id);
      }, TX_OPTIONS);
      results.push(
        r.allocated
          ? { leadId: id, allocated: true, detail: `Assigned to providers ${r.providerIds.join(", ")}`, assignmentIds: r.assignmentIds }
          : { leadId: id, allocated: false, detail: r.reason, assignmentIds: [] },
      );
    } catch (e) {
      results.push({ leadId: id, allocated: false, detail: (e as Error).message, assignmentIds: [] });
    }
  }
  return results;
}
